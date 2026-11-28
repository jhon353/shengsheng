from pathlib import Path
import subprocess

from config import get_ffmpeg_exe
from services.downloader import get_audio_duration

REVERB_FILTERS = {
    "dry": "",
    "studio": ",aecho=0.8:0.88:35|65:0.18|0.10",
    "ktv": ",aecho=0.8:0.88:60|120|185:0.32|0.22|0.12",
    "hall": ",aecho=0.8:0.9:80|160|260|380:0.42|0.32|0.22|0.14",
}


def mix_vocal_with_accompaniment(
    accompaniment_wav: Path,
    vocal_input: Path,
    output_mp3: Path,
    start_offset_sec: float = 0.0,
    offset_ms: int = 0,
    vocal_gain: float = 1.0,
    accomp_gain: float = 0.85,
    reverb_preset: str = "ktv",
    trim_to_vocal: bool = True,
) -> float:
    """
    Mix user's dry vocal recording with accompaniment using FFmpeg.
    - Handles both positive (adelay) and negative (atrim) alignment offsets.
    - Applies vocal polish (highpass 80Hz + subtle compressor + reverb preset).
    - When trim_to_vocal=True, trims output to the actual sung window with smooth fade-in/out.
    - Exports high-quality 320kbps MP3.
    """
    ffmpeg = get_ffmpeg_exe()

    accomp_duration = get_audio_duration(accompaniment_wav)
    vocal_duration = get_audio_duration(vocal_input)
    total_shift_ms = int(round(start_offset_sec * 1000)) + int(offset_ms)

    # Vocal filter chain: standardize to 44.1kHz stereo -> align -> clean & polish -> reverb -> gain
    vocal_filters = [
        "aresample=44100",
        "aformat=channel_layouts=stereo",
    ]

    if total_shift_ms > 0:
        vocal_filters.append(f"adelay={total_shift_ms}|{total_shift_ms}")
    elif total_shift_ms < 0:
        trim_sec = abs(total_shift_ms) / 1000.0
        vocal_filters.append(f"atrim=start={trim_sec:.4f}")
        vocal_filters.append("asetpts=PTS-STARTPTS")

    # Subtle vocal clarity: remove low-end mic rumble + smooth dynamic peaks
    vocal_filters.append("highpass=f=80")
    vocal_filters.append("acompressor=threshold=-18dB:ratio=3:attack=10:release=120:makeup=2dB")

    reverb_chain = REVERB_FILTERS.get(reverb_preset, REVERB_FILTERS["ktv"])
    if reverb_chain:
        vocal_filters.append(reverb_chain.lstrip(","))

    vocal_filters.append(f"volume={max(0.0, min(3.0, vocal_gain)):.3f}")

    accomp_filter = f"aresample=44100,aformat=channel_layouts=stereo,volume={max(0.0, min(2.0, accomp_gain)):.3f}"

    post_mix_filters: list[str] = []
    if trim_to_vocal and vocal_duration > 0.2 and accomp_duration > 0.5:
        vocal_start_on_song = max(0.0, total_shift_ms / 1000.0)
        vocal_effective_dur = (
            max(0.2, vocal_duration - abs(total_shift_ms) / 1000.0)
            if total_shift_ms < 0
            else vocal_duration
        )
        # Keep natural intro if user started within first 3s; otherwise 2s lead-in
        clip_start = 0.0 if start_offset_sec <= 3.0 else max(0.0, start_offset_sec - 2.0)
        # Keep 2.5s breathing tail after singing finishes
        clip_end = min(accomp_duration, vocal_start_on_song + vocal_effective_dur + 2.5)
        clip_dur = max(1.0, clip_end - clip_start)

        post_mix_filters.append(
            f"atrim=start={clip_start:.3f}:end={clip_end:.3f},asetpts=PTS-STARTPTS"
        )
        if clip_start > 0.5 and clip_dur > 1.5:
            post_mix_filters.append("afade=t=in:st=0:d=1.0")
        if clip_end < accomp_duration - 0.5 and clip_dur > 2.2:
            fade_dur = min(2.0, clip_dur * 0.25)
            post_mix_filters.append(
                f"afade=t=out:st={max(0.0, clip_dur - fade_dur):.3f}:d={fade_dur:.3f}"
            )

    post_mix_filters.append("alimiter=limit=0.95")

    filter_complex = (
        f"[0:a]{accomp_filter}[acc];"
        f"[1:a]{','.join(vocal_filters)}[vox];"
        f"[acc][vox]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,"
        f"{','.join(post_mix_filters)}[out]"
    )

    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(accompaniment_wav),
        "-i",
        str(vocal_input),
        "-filter_complex",
        filter_complex,
        "-map",
        "[out]",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "320k",
        str(output_mp3),
    ]

    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg 混音合成失败: {proc.stderr[-500:]}")

    return get_audio_duration(output_mp3)
