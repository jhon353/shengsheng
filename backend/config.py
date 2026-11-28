import os
import shutil
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
SONGS_DIR = DATA_DIR / "songs"
RECORDINGS_DIR = DATA_DIR / "recordings"
TMP_DIR = DATA_DIR / "tmp"

for d in (DATA_DIR, SONGS_DIR, RECORDINGS_DIR, TMP_DIR):
    d.mkdir(parents=True, exist_ok=True)

DEMUCS_MODEL = os.environ.get("KTV_DEMUCS_MODEL", "htdemucs")
WHISPER_MODEL = os.environ.get("KTV_WHISPER_MODEL", "small")


def get_ffmpeg_exe() -> str:
    """Resolve FFmpeg binary: prefer system ffmpeg, fallback to a standard-named symlink to imageio-ffmpeg."""
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg
    try:
        import imageio_ffmpeg

        bundled = Path(imageio_ffmpeg.get_ffmpeg_exe())
        # yt-dlp requires the executable to literally be named 'ffmpeg' when merging formats
        bin_dir = DATA_DIR / "bin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        link_path = bin_dir / "ffmpeg"
        if not link_path.exists() or link_path.resolve() != bundled.resolve():
            link_path.unlink(missing_ok=True)
            link_path.symlink_to(bundled)
        return str(link_path)
    except Exception as exc:
        raise RuntimeError(
            "未找到 FFmpeg。请安装 ffmpeg 或运行 uv sync 安装 imageio-ffmpeg。"
        ) from exc
