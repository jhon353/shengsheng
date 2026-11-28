import os
from pathlib import Path
from typing import Callable, Optional
import numpy as np
import soundfile as sf
import torch

from config import DEMUCS_MODEL
from services.downloader import encode_mp3

# Allow MPS fallback for any unsupported ops on Apple Silicon
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

_MODEL_CACHE: dict = {}


def get_best_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def _load_demucs_model(model_name: str = DEMUCS_MODEL):
    if model_name not in _MODEL_CACHE:
        from demucs.pretrained import get_model

        model = get_model(model_name)
        model.eval()
        _MODEL_CACHE[model_name] = model
    return _MODEL_CACHE[model_name]


def separate_vocals_accompaniment(
    original_wav: Path,
    song_dir: Path,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    model_name: str = DEMUCS_MODEL,
) -> tuple[Path, Path]:
    """
    Separate original.wav into vocals.wav and accompaniment.wav using Demucs,
    and also generate MP3 copies for snappy frontend playback.
    """
    from demucs.apply import apply_model

    if progress_cb:
        progress_cb(5, "正在准备伴奏提取...")

    model = _load_demucs_model(model_name)
    device = get_best_device()

    if progress_cb:
        progress_cb(15, "正在提取纯净伴奏与原唱...")

    audio_np, sr = sf.read(str(original_wav), dtype="float32", always_2d=True)
    # audio_np shape: (samples, channels) -> transpose to (channels, samples)
    if audio_np.shape[1] == 1:
        audio_np = np.repeat(audio_np, 2, axis=1)
    elif audio_np.shape[1] > 2:
        audio_np = audio_np[:, :2]

    wav = torch.from_numpy(audio_np.T.copy())  # (2, samples)

    # Normalize as Demucs expects
    ref = wav.mean(0)
    mean = ref.mean()
    std = ref.std() + 1e-8
    wav_norm = (wav - mean) / std

    def _run_on_device(dev: str) -> torch.Tensor:
        model.to(dev)
        with torch.no_grad():
            return apply_model(
                model,
                wav_norm.unsqueeze(0).to(dev),
                device=dev,
                shifts=1,
                split=True,
                overlap=0.25,
                progress=False,
            )[0].cpu()

    try:
        sources = _run_on_device(device)
    except Exception:
        if device != "cpu":
            if progress_cb:
                progress_cb(25, "继续提取伴奏中...")
            sources = _run_on_device("cpu")
        else:
            raise

    sources = sources * std + mean

    source_names = list(model.sources)
    vocals_idx = source_names.index("vocals")
    vocals_tensor = sources[vocals_idx]
    accomp_tensor = sum(
        sources[i] for i in range(len(source_names)) if i != vocals_idx
    )

    if progress_cb:
        progress_cb(80, "伴奏提取完成，正在保存音轨...")

    vocals_wav = song_dir / "vocals.wav"
    accomp_wav = song_dir / "accompaniment.wav"

    sf.write(
        str(vocals_wav),
        np.clip(vocals_tensor.T.numpy(), -1.0, 1.0),
        sr,
        subtype="PCM_16",
    )
    sf.write(
        str(accomp_wav),
        np.clip(accomp_tensor.T.numpy(), -1.0, 1.0),
        sr,
        subtype="PCM_16",
    )

    if progress_cb:
        progress_cb(90, "正在优化播放音质...")

    encode_mp3(vocals_wav, song_dir / "vocals.mp3", bitrate="256k")
    encode_mp3(accomp_wav, song_dir / "accompaniment.mp3", bitrate="256k")

    if progress_cb:
        progress_cb(100, "伴奏已就绪")

    return vocals_wav, accomp_wav
