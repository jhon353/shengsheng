from pathlib import Path
from typing import Callable, Optional
import re
import subprocess
import httpx
import soundfile as sf
import yt_dlp

from config import get_ffmpeg_exe


def get_audio_duration(audio_path: Path) -> float:
    """Return audio duration in seconds."""
    try:
        info = sf.info(str(audio_path))
        if info.duration > 0:
            return float(info.duration)
    except Exception:
        pass

    ffmpeg = get_ffmpeg_exe()
    proc = subprocess.run(
        [ffmpeg, "-i", str(audio_path)],
        capture_output=True,
        text=True,
    )
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.\d+)", proc.stderr)
    if match:
        h, m, s = int(match.group(1)), int(match.group(2)), float(match.group(3))
        return h * 3600 + m * 60 + s
    return 0.0


def convert_to_standard_wav(src_path: Path, dst_wav: Path) -> float:
    """Convert any audio/video file to 44.1kHz stereo 16-bit PCM WAV."""
    ffmpeg = get_ffmpeg_exe()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src_path),
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ar",
        "44100",
        "-ac",
        "2",
        str(dst_wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg 音频转码失败: {proc.stderr[-400:]}")
    return get_audio_duration(dst_wav)


def encode_mp3(src_wav: Path, dst_mp3: Path, bitrate: str = "256k") -> None:
    """Encode WAV to MP3 for fast browser streaming."""
    ffmpeg = get_ffmpeg_exe()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src_wav),
        "-codec:a",
        "libmp3lame",
        "-b:a",
        bitrate,
        str(dst_mp3),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg MP3 编码失败: {proc.stderr[-400:]}")


def _clean_bracketed_song_name(raw_inner: str) -> str:
    """Clean extracted song title like '晴天 Sunny Day' or '十年(國) [OT : 明年今日]'."""
    s = raw_inner.strip()
    # Remove nested parenthetical/bracketed tags like (國), [OT: ...], (Official...)
    s = re.sub(r"[\(\[（【].*?[\)\]）】]", "", s).strip()
    # If bilingual like '晴天 Sunny Day' or '江南 River South', keep the Chinese part if present
    cjk_match = re.match(r"^([\u4e00-\u9fff0-9·\s]+?)\s+[A-Za-z][A-Za-z0-9\s'!\-\.,&]+$", s)
    if cjk_match and len(cjk_match.group(1).strip()) >= 1:
        return cjk_match.group(1).strip()
    return s


def _clean_artist_name(raw_artist: str) -> str:
    """Clean artist name like '周杰倫 Jay Chou' -> '周杰伦' or keep English artist."""
    from zhconv import convert as zh_convert

    s = raw_artist.strip()
    s = re.sub(r"\s*-\s*Topic$", "", s, flags=re.IGNORECASE).strip()
    s = re.sub(r"\s*(Official|VEVO|Music|Records?)$", "", s, flags=re.IGNORECASE).strip()
    cjk_match = re.match(r"^([\u4e00-\u9fff·]+)\s+[A-Za-z].*$", s)
    if cjk_match:
        s = cjk_match.group(1).strip()
    return zh_convert(s, "zh-cn") if re.search(r"[\u4e00-\u9fff]", s) else s


def _guess_title_artist(raw_title: str, uploader: str) -> tuple[str, str]:
    """Extract clean song title & artist from YouTube/Bilibili MV titles."""
    from zhconv import convert as zh_convert

    cleaned = raw_title.strip()
    # Strip trailing/bracketed MV/Official/HD noise
    cleaned = re.sub(
        r"[-–—\|]?\s*(Official\s*(Music\s*)?Video|Official\s*MV|Official\s*Audio|官方完整版\s*MV|官方\s*MV|完整版\s*MV|MV)\s*$",
        "",
        cleaned,
        flags=re.IGNORECASE,
    ).strip()
    cleaned = re.sub(
        r"[\[\(【（]\s*(Official\s*(Music\s*)?Video|Official\s*MV|Official\s*Audio|MV|Live|Lyrics?|HD|4K|高清|无损|無損|纯享|完整版).*?[\]\)】）]",
        "",
        cleaned,
        flags=re.IGNORECASE,
    ).strip()

    # 1) Check 《Song》 or 【Song】 brackets (very common on CJK official MVs)
    bracket_match = re.search(r"[《【]([^》】]+)[》】]", cleaned)
    if bracket_match:
        song_title = _clean_bracketed_song_name(bracket_match.group(1))
        before = cleaned[: bracket_match.start()].strip(" -–—|")
        artist_raw = before or uploader or "未知歌手"
        song_title = zh_convert(song_title, "zh-cn") if re.search(r"[\u4e00-\u9fff]", song_title) else song_title
        return song_title or cleaned, _clean_artist_name(artist_raw)

    # 2) Check quoted song title like G.E.M. "泡沫" "BUBBLE"
    quote_match = re.search(r'["“]([^"”]+)["”]', cleaned)
    if quote_match:
        song_title = _clean_bracketed_song_name(quote_match.group(1))
        song_title = zh_convert(song_title, "zh-cn") if re.search(r"[\u4e00-\u9fff]", song_title) else song_title
        return song_title or cleaned, _clean_artist_name(uploader or "未知歌手")

    # 3) Standard "Artist - Title" format
    if " - " in cleaned:
        parts = cleaned.split(" - ", 1)
        song_title = _clean_bracketed_song_name(parts[1])
        song_title = zh_convert(song_title, "zh-cn") if re.search(r"[\u4e00-\u9fff]", song_title) else song_title
        return song_title or cleaned, _clean_artist_name(parts[0] or uploader or "未知歌手")

    final_title = zh_convert(cleaned, "zh-cn") if re.search(r"[\u4e00-\u9fff]", cleaned) else cleaned
    return final_title or "未命名歌曲", _clean_artist_name(uploader or "未知歌手")


def download_from_url(
    url: str,
    song_dir: Path,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    keep_mv: bool = False,
) -> dict:
    """Download audio (and optionally 720p H.264 MV video) & thumbnail via yt-dlp."""
    ffmpeg_path = get_ffmpeg_exe()
    raw_template = str(song_dir / "source_raw.%(ext)s")

    def hook(d: dict) -> None:
        if not progress_cb:
            return
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes") or 0
            label = "正在获取歌曲与 MV" if keep_mv else "正在获取歌曲音频"
            if total > 0:
                pct = min(95, int(downloaded / total * 100))
                progress_cb(pct, f"{label} ({pct}%)...")
            else:
                progress_cb(40, f"{label}...")
        elif status == "finished":
            progress_cb(96, "获取完成，准备提取伴奏...")

    if keep_mv:
        fmt = (
            "bestvideo[height<=720][vcodec^=avc1]+bestaudio[ext=m4a]/"
            "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/"
            "best[height<=720][ext=mp4]/bestaudio/best"
        )
    else:
        fmt = "bestaudio/best"

    ydl_opts = {
        "format": fmt,
        "outtmpl": raw_template,
        "ffmpeg_location": ffmpeg_path,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "progress_hooks": [hook],
        "socket_timeout": 30,
        "retries": 3,
    }
    if keep_mv:
        ydl_opts["merge_output_format"] = "mp4"

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=True)
        downloaded_file = Path(ydl.prepare_filename(info))

    # Locate downloaded file (yt-dlp may merge to .mp4)
    if keep_mv and (song_dir / "source_raw.mp4").exists():
        downloaded_file = song_dir / "source_raw.mp4"
    elif not downloaded_file.exists():
        candidates = list(song_dir.glob("source_raw.*"))
        if not candidates:
            raise RuntimeError("yt-dlp 下载完成但未找到媒体文件")
        downloaded_file = candidates[0]

    original_wav = song_dir / "original.wav"
    duration = convert_to_standard_wav(downloaded_file, original_wav)

    has_video = False
    if keep_mv and downloaded_file.suffix.lower() in (".mp4", ".webm", ".mkv"):
        mv_target = song_dir / "mv.mp4"
        if downloaded_file.suffix.lower() == ".mp4":
            downloaded_file.rename(mv_target)
            has_video = True
        else:
            # Remux/convert to browser-friendly mp4 (video-only muted track for KTV background)
            proc = subprocess.run(
                [
                    ffmpeg_path,
                    "-y",
                    "-i",
                    str(downloaded_file),
                    "-an",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "24",
                    "-movflags",
                    "+faststart",
                    str(mv_target),
                ],
                capture_output=True,
                text=True,
            )
            has_video = proc.returncode == 0 and mv_target.exists()
            downloaded_file.unlink(missing_ok=True)
    else:
        try:
            downloaded_file.unlink(missing_ok=True)
        except Exception:
            pass

    # Try downloading thumbnail cover
    has_cover = False
    thumb_url = info.get("thumbnail")
    if thumb_url:
        try:
            resp = httpx.get(thumb_url, timeout=10.0, follow_redirects=True)
            if resp.status_code == 200 and len(resp.content) > 1000:
                (song_dir / "cover.jpg").write_bytes(resp.content)
                has_cover = True
        except Exception:
            pass

    raw_title = info.get("track") or info.get("title") or "未命名歌曲"
    raw_artist = info.get("artist") or info.get("uploader") or info.get("channel") or "未知歌手"
    guessed_title, guessed_artist = _guess_title_artist(raw_title, raw_artist)
    if info.get("track") and info.get("artist"):
        guessed_title = str(info["track"]).strip()
        guessed_artist = str(info["artist"]).strip()

    return {
        "title": guessed_title,
        "artist": guessed_artist,
        "duration": duration or float(info.get("duration") or 0.0),
        "has_cover": has_cover,
        "has_video": has_video,
    }
