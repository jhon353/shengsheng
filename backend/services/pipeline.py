from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
import json
import shutil
import threading
import uuid
import numpy as np
import soundfile as sf

from config import RECORDINGS_DIR, SONGS_DIR
from models import (
    JobStatus,
    LyricLine,
    RecordingMetadata,
    SongMetadata,
    SongSummary,
    WordTimestamp,
)
from services.downloader import (
    convert_to_standard_wav,
    download_from_url,
    encode_mp3,
)
from services.lyrics import (
    estimate_lyrics_offset,
    fetch_best_lrclib_lyrics,
    transcribe_vocals_whisper,
)
from services.separator import separate_vocals_accompaniment

_EXECUTOR = ThreadPoolExecutor(max_workers=2)
_JOBS_LOCK = threading.Lock()
_JOBS: dict[str, JobStatus] = {}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_job(job_id: str) -> Optional[JobStatus]:
    with _JOBS_LOCK:
        return _JOBS.get(job_id)


def list_jobs() -> list[JobStatus]:
    with _JOBS_LOCK:
        return list(_JOBS.values())


def _update_job(job_id: str, **kwargs) -> None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            return
        updated = job.model_copy(update=kwargs)
        _JOBS[job_id] = updated


def _song_meta_path(song_id: str) -> Path:
    return SONGS_DIR / song_id / "meta.json"


def save_song_metadata(meta: SongMetadata) -> None:
    path = _song_meta_path(meta.id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(meta.model_dump_json(indent=2), encoding="utf-8")


def load_song_metadata(song_id: str) -> Optional[SongMetadata]:
    path = _song_meta_path(song_id)
    if not path.exists():
        return None
    try:
        return SongMetadata.model_validate_json(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def list_songs() -> list[SongSummary]:
    items: list[SongSummary] = []
    if not SONGS_DIR.exists():
        return items
    for sub in SONGS_DIR.iterdir():
        if not sub.is_dir():
            continue
        meta = load_song_metadata(sub.name)
        if not meta:
            continue
        items.append(
            SongSummary(
                id=meta.id,
                title=meta.title,
                artist=meta.artist,
                source_type=meta.source_type,
                source_url=meta.source_url,
                duration=meta.duration,
                has_cover=meta.has_cover,
                has_video=meta.has_video,
                lyrics_source=meta.lyrics_source,
                lyrics_count=len(meta.lyrics),
                created_at=meta.created_at,
            )
        )
    items.sort(key=lambda s: s.created_at, reverse=True)
    return items


def delete_song(song_id: str) -> bool:
    song_dir = SONGS_DIR / song_id
    if not song_dir.exists():
        return False
    shutil.rmtree(song_dir, ignore_errors=True)
    return True


def _recording_meta_path(rec_id: str) -> Path:
    return RECORDINGS_DIR / f"{rec_id}.json"


def save_recording_metadata(meta: RecordingMetadata) -> None:
    _recording_meta_path(meta.id).write_text(
        meta.model_dump_json(indent=2), encoding="utf-8"
    )


def load_recording_metadata(rec_id: str) -> Optional[RecordingMetadata]:
    path = _recording_meta_path(rec_id)
    if not path.exists():
        return None
    try:
        return RecordingMetadata.model_validate_json(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def list_recordings() -> list[RecordingMetadata]:
    items: list[RecordingMetadata] = []
    if not RECORDINGS_DIR.exists():
        return items
    for f in RECORDINGS_DIR.glob("*.json"):
        try:
            items.append(
                RecordingMetadata.model_validate_json(f.read_text(encoding="utf-8"))
            )
        except Exception:
            continue
    items.sort(key=lambda r: r.created_at, reverse=True)
    return items


def delete_recording(rec_id: str) -> bool:
    meta_path = _recording_meta_path(rec_id)
    mp3_path = RECORDINGS_DIR / f"{rec_id}.mp3"
    existed = meta_path.exists() or mp3_path.exists()
    meta_path.unlink(missing_ok=True)
    mp3_path.unlink(missing_ok=True)
    return existed


def _run_lyrics_step(
    job_id: str,
    vocals_wav: Path,
    title: str,
    artist: str,
    duration: float,
    lyrics_mode: str,
    whisper_model: Optional[str],
) -> tuple[list[LyricLine], str, float]:
    if lyrics_mode == "none":
        return [], "none", 0.0

    if lyrics_mode in ("auto", "lrclib"):
        _update_job(job_id, stage="lyrics", progress=76, message="正在匹配同步歌词...")
        matched = fetch_best_lrclib_lyrics(title, artist, duration)
        if matched:
            _update_job(
                job_id,
                stage="lyrics",
                progress=90,
                message="正在自动对拍歌词...",
            )
            offset = estimate_lyrics_offset(matched, vocals_wav)
            _update_job(
                job_id,
                stage="lyrics",
                progress=96,
                message=f"歌词已匹配并完成对拍（共 {len(matched)} 句）",
            )
            return matched, "lrclib", offset
        if lyrics_mode == "lrclib":
            return [], "none", 0.0

    # Run faster-whisper on vocals
    def whisper_cb(pct: int, msg: str):
        overall = 76 + int(pct * 0.22)
        _update_job(job_id, stage="lyrics", progress=min(98, overall), message=msg)

    try:
        lines = transcribe_vocals_whisper(
            vocals_wav, model_size=whisper_model, progress_cb=whisper_cb
        )
        return lines, ("whisper" if lines else "none"), 0.0
    except Exception as exc:
        _update_job(
            job_id,
            stage="lyrics",
            progress=95,
            message=f"自动识别歌词跳过（可稍后手动粘贴或重试）: {exc}",
        )
        return [], "none", 0.0


def start_url_import_job(
    url: str,
    title: Optional[str] = None,
    artist: Optional[str] = None,
    lyrics_mode: str = "auto",
    whisper_model: Optional[str] = None,
    keep_mv: bool = False,
) -> JobStatus:
    job_id = uuid.uuid4().hex[:12]
    song_id = uuid.uuid4().hex[:10]
    job = JobStatus(
        id=job_id,
        stage="queued",
        progress=0,
        message="已加入队列，准备拉取音源...",
        song_id=song_id,
        title=title or url,
    )
    with _JOBS_LOCK:
        _JOBS[job_id] = job

    def worker():
        song_dir = SONGS_DIR / song_id
        song_dir.mkdir(parents=True, exist_ok=True)
        try:
            _update_job(job_id, stage="downloading", progress=5, message="正在解析视频/音频链接...")

            def dl_cb(pct: int, msg: str):
                _update_job(
                    job_id,
                    stage="downloading",
                    progress=5 + int(pct * 0.20),
                    message=msg,
                )

            info = download_from_url(url, song_dir, progress_cb=dl_cb, keep_mv=keep_mv)
            final_title = (title or "").strip() or info["title"]
            final_artist = (artist or "").strip() or info["artist"]
            duration = info["duration"]
            _update_job(job_id, title=final_title)

            def sep_cb(pct: int, msg: str):
                _update_job(
                    job_id,
                    stage="separating",
                    progress=25 + int(pct * 0.50),
                    message=msg,
                )

            vocals_wav, _ = separate_vocals_accompaniment(
                song_dir / "original.wav", song_dir, progress_cb=sep_cb
            )

            lyrics, lyrics_src, lyrics_offset = _run_lyrics_step(
                job_id,
                vocals_wav,
                final_title,
                final_artist,
                duration,
                lyrics_mode,
                whisper_model,
            )

            meta = SongMetadata(
                id=song_id,
                title=final_title,
                artist=final_artist,
                source_type="url",
                source_url=url,
                duration=round(duration, 2),
                has_cover=bool(info["has_cover"]),
                has_video=bool(info.get("has_video", False)),
                has_vocals=True,
                has_accompaniment=True,
                lyrics_source=lyrics_src,  # type: ignore[arg-type]
                lyrics_offset=lyrics_offset,
                lyrics=lyrics,
                created_at=_now_iso(),
            )
            save_song_metadata(meta)
            _update_job(
                job_id,
                stage="done",
                progress=100,
                message="歌曲准备就绪，可以开唱！",
                song_id=song_id,
                title=final_title,
            )
        except Exception as exc:
            shutil.rmtree(song_dir, ignore_errors=True)
            _update_job(
                job_id,
                stage="error",
                progress=0,
                message="处理失败",
                error=str(exc),
            )

    _EXECUTOR.submit(worker)
    return job


def start_upload_import_job(
    temp_file: Path,
    original_filename: str,
    title: Optional[str] = None,
    artist: Optional[str] = None,
    lyrics_mode: str = "auto",
    whisper_model: Optional[str] = None,
) -> JobStatus:
    job_id = uuid.uuid4().hex[:12]
    song_id = uuid.uuid4().hex[:10]
    stem = Path(original_filename).stem
    guessed_title = (title or "").strip() or stem
    guessed_artist = (artist or "").strip() or "本地音源"
    if not title and " - " in stem:
        parts = stem.split(" - ", 1)
        guessed_artist = (artist or "").strip() or parts[0].strip()
        guessed_title = parts[1].strip() or stem

    job = JobStatus(
        id=job_id,
        stage="queued",
        progress=0,
        message="已接收文件，准备转码与伴奏分离...",
        song_id=song_id,
        title=guessed_title,
    )
    with _JOBS_LOCK:
        _JOBS[job_id] = job

    def worker():
        song_dir = SONGS_DIR / song_id
        song_dir.mkdir(parents=True, exist_ok=True)
        try:
            _update_job(job_id, stage="converting", progress=10, message="正在处理音频文件...")
            original_wav = song_dir / "original.wav"
            duration = convert_to_standard_wav(temp_file, original_wav)

            def sep_cb(pct: int, msg: str):
                _update_job(
                    job_id,
                    stage="separating",
                    progress=20 + int(pct * 0.55),
                    message=msg,
                )

            vocals_wav, _ = separate_vocals_accompaniment(
                original_wav, song_dir, progress_cb=sep_cb
            )

            lyrics, lyrics_src, lyrics_offset = _run_lyrics_step(
                job_id,
                vocals_wav,
                guessed_title,
                guessed_artist,
                duration,
                lyrics_mode,
                whisper_model,
            )

            meta = SongMetadata(
                id=song_id,
                title=guessed_title,
                artist=guessed_artist,
                source_type="upload",
                source_url=None,
                duration=round(duration, 2),
                has_cover=False,
                has_vocals=True,
                has_accompaniment=True,
                lyrics_source=lyrics_src,  # type: ignore[arg-type]
                lyrics_offset=lyrics_offset,
                lyrics=lyrics,
                created_at=_now_iso(),
            )
            save_song_metadata(meta)
            _update_job(
                job_id,
                stage="done",
                progress=100,
                message="歌曲准备就绪，可以开唱！",
                song_id=song_id,
                title=guessed_title,
            )
        except Exception as exc:
            shutil.rmtree(song_dir, ignore_errors=True)
            _update_job(
                job_id,
                stage="error",
                progress=0,
                message="处理失败",
                error=str(exc),
            )
        finally:
            temp_file.unlink(missing_ok=True)

    _EXECUTOR.submit(worker)
    return job


def start_whisper_lyrics_job(
    song_id: str,
    whisper_model: Optional[str] = None,
) -> JobStatus:
    meta = load_song_metadata(song_id)
    if not meta:
        raise ValueError("歌曲不存在")
    vocals_wav = SONGS_DIR / song_id / "vocals.wav"
    if not vocals_wav.exists():
        raise ValueError("该歌曲缺少分离人声文件")

    job_id = uuid.uuid4().hex[:12]
    job = JobStatus(
        id=job_id,
        stage="lyrics",
        progress=5,
        message="正在准备语音听写逐字歌词...",
        song_id=song_id,
        title=meta.title,
    )
    with _JOBS_LOCK:
        _JOBS[job_id] = job

    def worker():
        try:
            def cb(pct: int, msg: str):
                _update_job(job_id, stage="lyrics", progress=pct, message=msg)

            lines = transcribe_vocals_whisper(
                vocals_wav, model_size=whisper_model, progress_cb=cb
            )
            fresh = load_song_metadata(song_id)
            if fresh:
                fresh.lyrics = lines
                fresh.lyrics_source = "whisper"
                fresh.lyrics_offset = 0.0
                save_song_metadata(fresh)
            _update_job(
                job_id,
                stage="done",
                progress=100,
                message=f"Whisper 歌词生成完成（共 {len(lines)} 句）",
            )
        except Exception as exc:
            _update_job(
                job_id,
                stage="error",
                progress=0,
                message="Whisper 识别失败",
                error=str(exc),
            )

    _EXECUTOR.submit(worker)
    return job


def create_demo_song() -> SongMetadata:
    """
    Generate a pleasant 32-second synth-pop karaoke test track locally
    with separate accompaniment & guide-melody vocals and word-level timestamps,
    so the user can test singing, recording, alignment, and FFmpeg mixing immediately.
    """
    song_id = "demo-twinkle"
    song_dir = SONGS_DIR / song_id
    song_dir.mkdir(parents=True, exist_ok=True)

    sr = 44100
    bpm = 100.0
    beat_sec = 60.0 / bpm  # 0.6s per beat
    total_beats = 48  # 28.8s
    duration = total_beats * beat_sec
    n_samples = int(sr * duration)
    t = np.linspace(0, duration, n_samples, endpoint=False, dtype=np.float32)

    # Warm C - G - Am - F chord progression (each 4 beats)
    chords = [
        [261.63, 329.63, 392.00],  # C
        [196.00, 246.94, 392.00],  # G
        [220.00, 261.63, 329.63],  # Am
        [174.61, 220.00, 349.23],  # F
    ]

    accomp = np.zeros(n_samples, dtype=np.float32)
    for bar in range(total_beats // 4):
        chord = chords[bar % len(chords)]
        start_s = int(bar * 4 * beat_sec * sr)
        end_s = min(n_samples, int((bar + 1) * 4 * beat_sec * sr))
        seg_t = np.linspace(0, (end_s - start_s) / sr, end_s - start_s, endpoint=False)
        env = np.minimum(1.0, seg_t / 0.08) * np.exp(-seg_t * 0.45)
        pad = np.zeros_like(seg_t)
        for freq in chord:
            pad += 0.12 * np.sin(2 * np.pi * freq * seg_t)
            pad += 0.04 * np.sin(2 * np.pi * (freq * 2) * seg_t)
        # Bass root
        pad += 0.14 * np.sin(2 * np.pi * (chord[0] / 2) * seg_t) * np.exp(-seg_t * 0.9)
        accomp[start_s:end_s] += (pad * env).astype(np.float32)

    # Soft kick & hi-hat groove
    for b in range(total_beats):
        pos = int(b * beat_sec * sr)
        hit_len = min(int(0.15 * sr), n_samples - pos)
        if hit_len <= 0:
            continue
        ht = np.linspace(0, hit_len / sr, hit_len, endpoint=False)
        if b % 2 == 0:
            # Soft kick
            f_sweep = 110 * np.exp(-ht * 28) + 42
            kick = 0.28 * np.sin(2 * np.pi * np.cumsum(f_sweep) / sr) * np.exp(-ht * 16)
            accomp[pos : pos + hit_len] += kick.astype(np.float32)
        else:
            # Soft clap/rim
            rng = np.random.default_rng(b)
            snare = 0.06 * rng.standard_normal(hit_len) * np.exp(-ht * 35)
            accomp[pos : pos + hit_len] += snare.astype(np.float32)

    # Guide melody (simulating separated "vocals" track so original/accomp switch is audible!)
    notes_map = {
        "C4": 261.63,
        "D4": 293.66,
        "E4": 329.63,
        "F4": 349.23,
        "G4": 392.00,
        "A4": 440.00,
        "C5": 523.25,
    }

    # Phrase starts after 4-beat intro (beat 4)
    phrases = [
        (4, [("一", "C4", 1), ("闪", "C4", 1), ("一", "G4", 1), ("闪", "G4", 1), ("亮", "A4", 1), ("晶", "A4", 1), ("晶", "G4", 2)]),
        (12, [("满", "F4", 1), ("天", "F4", 1), ("都", "E4", 1), ("是", "E4", 1), ("小", "D4", 1), ("星", "D4", 1), ("星", "C4", 2)]),
        (20, [("挂", "G4", 1), ("在", "G4", 1), ("天", "F4", 1), ("空", "F4", 1), ("放", "E4", 1), ("光", "E4", 1), ("明", "D4", 2)]),
        (28, [("好", "G4", 1), ("像", "G4", 1), ("许", "F4", 1), ("多", "F4", 1), ("小", "E4", 1), ("眼", "E4", 1), ("睛", "D4", 2)]),
        (36, [("一", "C4", 1), ("闪", "C4", 1), ("一", "G4", 1), ("闪", "G4", 1), ("亮", "A4", 1), ("晶", "A4", 1), ("晶", "G4", 2)]),
    ]

    vocals = np.zeros(n_samples, dtype=np.float32)
    lyrics: list[LyricLine] = [
        LyricLine(start=0.0, end=round(4 * beat_sec, 3), text="♪ 前奏准备（戴上耳机开始练唱） ♪", words=[])
    ]

    for start_beat, syls in phrases:
        cur = start_beat
        words: list[WordTimestamp] = []
        line_text = ""
        line_start = cur * beat_sec
        for ch, note_name, dur_beats in syls:
            w_start = cur * beat_sec
            w_end = (cur + dur_beats) * beat_sec
            words.append(WordTimestamp(word=ch, start=round(w_start, 3), end=round(w_end, 3)))
            line_text += ch

            s_idx = int(w_start * sr)
            e_idx = min(n_samples, int(w_end * sr))
            seg_t = np.linspace(0, (e_idx - s_idx) / sr, e_idx - s_idx, endpoint=False)
            freq = notes_map[note_name]
            vibrato = 1.0 + 0.004 * np.sin(2 * np.pi * 5.2 * seg_t)
            env = np.minimum(1.0, seg_t / 0.03) * np.minimum(1.0, (seg_t[-1] - seg_t) / 0.05 + 1e-4)
            tone = (
                0.24 * np.sin(2 * np.pi * freq * vibrato * seg_t)
                + 0.08 * np.sin(2 * np.pi * 2 * freq * vibrato * seg_t)
            ) * env
            vocals[s_idx:e_idx] += tone.astype(np.float32)
            cur += dur_beats

        lyrics.append(
            LyricLine(
                start=round(line_start, 3),
                end=round(cur * beat_sec, 3),
                text=line_text,
                words=words,
            )
        )

    accomp_stereo = np.stack([accomp, accomp], axis=1)
    vocals_stereo = np.stack([vocals, vocals], axis=1)
    orig_stereo = np.clip(accomp_stereo + vocals_stereo, -1.0, 1.0)

    sf.write(str(song_dir / "original.wav"), orig_stereo, sr, subtype="PCM_16")
    sf.write(str(song_dir / "accompaniment.wav"), np.clip(accomp_stereo, -1.0, 1.0), sr, subtype="PCM_16")
    sf.write(str(song_dir / "vocals.wav"), np.clip(vocals_stereo, -1.0, 1.0), sr, subtype="PCM_16")
    encode_mp3(song_dir / "accompaniment.wav", song_dir / "accompaniment.mp3", bitrate="192k")
    encode_mp3(song_dir / "vocals.wav", song_dir / "vocals.mp3", bitrate="192k")

    meta = SongMetadata(
        id=song_id,
        title="小星星 (体验试唱曲)",
        artist="LocalKTV 内置示范",
        source_type="demo",
        source_url=None,
        duration=round(duration, 2),
        has_cover=False,
        has_vocals=True,
        has_accompaniment=True,
        lyrics_source="demo",
        lyrics=lyrics,
        created_at=_now_iso(),
    )
    save_song_metadata(meta)
    return meta
