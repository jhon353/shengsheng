from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
import shutil
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from config import RECORDINGS_DIR, SONGS_DIR, TMP_DIR, get_ffmpeg_exe
from models import (
    ImportUrlRequest,
    JobStatus,
    LyricsOffsetUpdateRequest,
    LyricsSearchResult,
    LyricsUpdateRequest,
    MvSearchCandidate,
    RecordingMetadata,
    SongMetadata,
    SongSuggestion,
    SongSummary,
)
from services.lyrics import (
    estimate_lyrics_offset,
    lines_to_lrc,
    parse_lrc,
    search_lrclib,
)
from services.mixer import mix_vocal_with_accompaniment
from services.search import search_best_mvs, suggest_song_queries
from services.pipeline import (
    create_demo_song,
    delete_recording,
    delete_song,
    get_job,
    list_jobs,
    list_recordings,
    list_songs,
    load_recording_metadata,
    load_song_metadata,
    save_recording_metadata,
    save_song_metadata,
    start_upload_import_job,
    start_url_import_job,
    start_whisper_lyrics_job,
)
from services.separator import get_best_device

app = FastAPI(title="LocalKTV Studio API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health_check():
    ffmpeg_ok = False
    ffmpeg_path = ""
    try:
        ffmpeg_path = get_ffmpeg_exe()
        ffmpeg_ok = True
    except Exception:
        pass

    return {
        "status": "ok",
        "ffmpeg": ffmpeg_ok,
        "ffmpeg_path": ffmpeg_path,
        "device": get_best_device(),
        "songs_count": len(list_songs()),
        "recordings_count": len(list_recordings()),
    }


@app.get("/api/songs", response_model=list[SongSummary])
def api_list_songs():
    return list_songs()


@app.post("/api/songs/demo", response_model=SongMetadata)
def api_create_demo_song():
    return create_demo_song()


@app.get("/api/search/suggest", response_model=list[SongSuggestion])
def api_search_suggest(
    q: str = Query(..., min_length=1),
    limit: int = Query(6, ge=1, le=10),
):
    return suggest_song_queries(q, limit=limit)


@app.get("/api/search/mv", response_model=list[MvSearchCandidate])
def api_search_mv(
    q: str = Query(..., min_length=1),
    limit: int = Query(8, ge=1, le=15),
):
    return search_best_mvs(q, limit=limit)


@app.post("/api/songs/import-url", response_model=JobStatus)
def api_import_url(req: ImportUrlRequest):
    url = req.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="请输入有效的 http/https 链接（支持 B站 / YouTube）")
    return start_url_import_job(
        url=url,
        title=req.title,
        artist=req.artist,
        lyrics_mode=req.lyrics_mode,
        whisper_model=req.whisper_model,
        keep_mv=req.keep_mv,
    )


@app.post("/api/songs/upload", response_model=JobStatus)
async def api_upload_song(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    artist: Optional[str] = Form(None),
    lyrics_mode: str = Form("auto"),
    whisper_model: Optional[str] = Form(None),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="未选择文件")
    ext = Path(file.filename).suffix.lower() or ".mp3"
    tmp_path = TMP_DIR / f"upload_{uuid.uuid4().hex[:12]}{ext}"
    with tmp_path.open("wb") as out:
        shutil.copyfileobj(file.file, out)

    return start_upload_import_job(
        temp_file=tmp_path,
        original_filename=file.filename,
        title=title,
        artist=artist,
        lyrics_mode=lyrics_mode,
        whisper_model=whisper_model,
    )


@app.get("/api/jobs", response_model=list[JobStatus])
def api_list_jobs():
    return list_jobs()


@app.get("/api/jobs/{job_id}", response_model=JobStatus)
def api_get_job(job_id: str):
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    return job


@app.get("/api/songs/{song_id}", response_model=SongMetadata)
def api_get_song(song_id: str):
    meta = load_song_metadata(song_id)
    if not meta:
        raise HTTPException(status_code=404, detail="歌曲不存在")
    return meta


@app.delete("/api/songs/{song_id}")
def api_delete_song(song_id: str):
    if not delete_song(song_id):
        raise HTTPException(status_code=404, detail="歌曲不存在")
    return {"ok": True}


@app.get("/api/songs/{song_id}/lrc")
def api_get_song_lrc(song_id: str):
    meta = load_song_metadata(song_id)
    if not meta:
        raise HTTPException(status_code=404, detail="歌曲不存在")
    return {"lrc": lines_to_lrc(meta.lyrics)}


@app.put("/api/songs/{song_id}/lyrics", response_model=SongMetadata)
def api_update_lyrics(song_id: str, req: LyricsUpdateRequest):
    meta = load_song_metadata(song_id)
    if not meta:
        raise HTTPException(status_code=404, detail="歌曲不存在")
    if req.lines is not None:
        meta.lyrics = req.lines
    elif req.lrc_text is not None:
        meta.lyrics = parse_lrc(req.lrc_text, total_duration=meta.duration)
    else:
        raise HTTPException(status_code=400, detail="请提供 lrc_text 或 lines")
    meta.lyrics_source = req.source

    vocals_wav = SONGS_DIR / song_id / "vocals.wav"
    if req.auto_align and req.source == "lrclib" and vocals_wav.exists():
        meta.lyrics_offset = estimate_lyrics_offset(meta.lyrics, vocals_wav)
    else:
        meta.lyrics_offset = 0.0

    save_song_metadata(meta)
    return meta


@app.patch("/api/songs/{song_id}/lyrics/offset", response_model=SongMetadata)
def api_update_lyrics_offset(song_id: str, req: LyricsOffsetUpdateRequest):
    meta = load_song_metadata(song_id)
    if not meta:
        raise HTTPException(status_code=404, detail="歌曲不存在")
    meta.lyrics_offset = round(max(-30.0, min(90.0, float(req.offset))), 2)
    save_song_metadata(meta)
    return meta


@app.post("/api/songs/{song_id}/lyrics/auto-align", response_model=SongMetadata)
def api_auto_align_lyrics(song_id: str):
    meta = load_song_metadata(song_id)
    if not meta:
        raise HTTPException(status_code=404, detail="歌曲不存在")
    vocals_wav = SONGS_DIR / song_id / "vocals.wav"
    if not vocals_wav.exists():
        raise HTTPException(status_code=400, detail="该歌曲缺少分离人声轨，无法自动对齐")
    meta.lyrics_offset = estimate_lyrics_offset(meta.lyrics, vocals_wav)
    save_song_metadata(meta)
    return meta


@app.post("/api/songs/{song_id}/lyrics/whisper", response_model=JobStatus)
def api_whisper_lyrics(song_id: str, model: Optional[str] = Query(None)):
    try:
        return start_whisper_lyrics_job(song_id, whisper_model=model)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/lyrics/search", response_model=list[LyricsSearchResult])
def api_search_lyrics(
    q: str = Query(..., min_length=1),
    artist: str = Query(""),
    duration: Optional[float] = Query(None),
):
    return search_lrclib(q, artist=artist, duration=duration)


@app.get("/api/songs/{song_id}/audio/{track}")
def api_get_song_audio(song_id: str, track: str):
    song_dir = SONGS_DIR / song_id
    if not song_dir.exists():
        raise HTTPException(status_code=404, detail="歌曲不存在")

    if track == "cover":
        cover_path = song_dir / "cover.jpg"
        if not cover_path.exists():
            raise HTTPException(status_code=404, detail="无封面")
        return FileResponse(cover_path, media_type="image/jpeg")

    if track == "video":
        mv_path = song_dir / "mv.mp4"
        if not mv_path.exists():
            raise HTTPException(status_code=404, detail="无 MV 视频")
        return FileResponse(mv_path, media_type="video/mp4")

    if track == "accompaniment":
        mp3 = song_dir / "accompaniment.mp3"
        wav = song_dir / "accompaniment.wav"
        target = mp3 if mp3.exists() else wav
    elif track == "vocals":
        mp3 = song_dir / "vocals.mp3"
        wav = song_dir / "vocals.wav"
        target = mp3 if mp3.exists() else wav
    elif track == "original":
        target = song_dir / "original.wav"
    else:
        raise HTTPException(status_code=400, detail="未知音轨类型")

    if not target.exists():
        raise HTTPException(status_code=404, detail="音轨文件不存在")

    media_type = "audio/mpeg" if target.suffix == ".mp3" else "audio/wav"
    return FileResponse(target, media_type=media_type)


@app.post("/api/songs/{song_id}/mix", response_model=RecordingMetadata)
async def api_mix_song(
    song_id: str,
    vocal_file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    start_offset_sec: float = Form(0.0),
    offset_ms: int = Form(0),
    vocal_gain: float = Form(1.0),
    accomp_gain: float = Form(0.85),
    reverb_preset: str = Form("ktv"),
    trim_to_vocal: bool = Form(True),
):
    meta = load_song_metadata(song_id)
    if not meta:
        raise HTTPException(status_code=404, detail="歌曲不存在")

    accomp_wav = SONGS_DIR / song_id / "accompaniment.wav"
    if not accomp_wav.exists():
        raise HTTPException(status_code=404, detail="缺少伴奏文件")

    ext = Path(vocal_file.filename or "vocal.wav").suffix.lower() or ".wav"
    tmp_vocal = TMP_DIR / f"vocal_{uuid.uuid4().hex[:12]}{ext}"
    with tmp_vocal.open("wb") as out:
        shutil.copyfileobj(vocal_file.file, out)

    rec_id = uuid.uuid4().hex[:12]
    output_mp3 = RECORDINGS_DIR / f"{rec_id}.mp3"

    try:
        duration = mix_vocal_with_accompaniment(
            accompaniment_wav=accomp_wav,
            vocal_input=tmp_vocal,
            output_mp3=output_mp3,
            start_offset_sec=start_offset_sec,
            offset_ms=offset_ms,
            vocal_gain=vocal_gain,
            accomp_gain=accomp_gain,
            reverb_preset=reverb_preset,
            trim_to_vocal=trim_to_vocal,
        )
    except Exception as exc:
        output_mp3.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        tmp_vocal.unlink(missing_ok=True)

    rec_title = (title or "").strip() or f"{meta.title} (我的翻唱)"
    preset_valid = reverb_preset if reverb_preset in ("dry", "studio", "ktv", "hall") else "ktv"
    rec = RecordingMetadata(
        id=rec_id,
        song_id=song_id,
        song_title=meta.title,
        song_artist=meta.artist,
        title=rec_title,
        duration=round(duration, 2),
        offset_ms=offset_ms,
        vocal_gain=round(vocal_gain, 2),
        accomp_gain=round(accomp_gain, 2),
        reverb_preset=preset_valid,  # type: ignore[arg-type]
        created_at=datetime.now(timezone.utc).isoformat(),
    )
    save_recording_metadata(rec)
    return rec


@app.get("/api/recordings", response_model=list[RecordingMetadata])
def api_list_recordings():
    return list_recordings()


@app.get("/api/recordings/{rec_id}/audio")
def api_get_recording_audio(rec_id: str, download: bool = Query(False)):
    meta = load_recording_metadata(rec_id)
    mp3_path = RECORDINGS_DIR / f"{rec_id}.mp3"
    if not meta or not mp3_path.exists():
        raise HTTPException(status_code=404, detail="作品不存在")

    filename = f"{meta.title}.mp3".replace("/", "_")
    if download:
        return FileResponse(
            mp3_path,
            media_type="audio/mpeg",
            filename=filename,
        )
    return FileResponse(mp3_path, media_type="audio/mpeg")


@app.delete("/api/recordings/{rec_id}")
def api_delete_recording(rec_id: str):
    if not delete_recording(rec_id):
        raise HTTPException(status_code=404, detail="作品不存在")
    return {"ok": True}
