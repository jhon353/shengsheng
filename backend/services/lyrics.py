from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from pathlib import Path
from typing import Callable, Optional
import re
import statistics
import httpx
import numpy as np
import soundfile as sf
from zhconv import convert as zh_convert

from config import WHISPER_MODEL
from models import LyricLine, LyricsSearchResult, WordTimestamp

_WHISPER_CACHE: dict = {}

LRC_TIME_PATTERN = re.compile(r"\[(\d{1,3}):(\d{2})(?:[\.:](\d{1,3}))?\]")


def parse_lrc(lrc_text: str, total_duration: float = 0.0) -> list[LyricLine]:
    """Parse standard .lrc lyrics into sorted LyricLine entries."""
    raw_entries: list[tuple[float, str]] = []

    for raw_line in lrc_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        matches = list(LRC_TIME_PATTERN.finditer(line))
        if not matches:
            continue
        text = LRC_TIME_PATTERN.sub("", line).strip()
        if not text:
            continue
        for m in matches:
            minutes = int(m.group(1))
            seconds = int(m.group(2))
            frac_str = m.group(3) or "0"
            if len(frac_str) == 1:
                frac = int(frac_str) / 10.0
            elif len(frac_str) == 2:
                frac = int(frac_str) / 100.0
            else:
                frac = int(frac_str[:3]) / 1000.0
            ts = round(minutes * 60 + seconds + frac, 3)
            raw_entries.append((ts, text))

    raw_entries.sort(key=lambda item: item[0])

    result: list[LyricLine] = []
    for i, (start, text) in enumerate(raw_entries):
        if i + 1 < len(raw_entries):
            end = max(start + 0.4, raw_entries[i + 1][0])
        else:
            end = max(start + 4.0, total_duration) if total_duration > start else start + 4.0
        result.append(LyricLine(start=start, end=round(end, 3), text=text, words=[]))

    return result


def lines_to_lrc(lines: list[LyricLine]) -> str:
    """Serialize LyricLine entries to editable .lrc text."""
    out = []
    for line in lines:
        mins = int(line.start // 60)
        secs = line.start - mins * 60
        out.append(f"[{mins:02d}:{secs:05.2f}]{line.text}")
    return "\n".join(out)


def _extract_clean_query(query: str, artist: str = "") -> tuple[str, str]:
    """Clean raw YouTube/MV titles into crisp (song_title, artist) for LRCLIB search."""
    from services.downloader import _guess_title_artist, _clean_artist_name

    q = query.strip()
    a = artist.strip()
    # If query still looks like a raw YouTube MV title with brackets or 'Official', parse it!
    if re.search(r"[《》【】]|official|music\s*video|\bmv\b", q, re.IGNORECASE):
        parsed_title, parsed_artist = _guess_title_artist(q, a)
        return parsed_title, (_clean_artist_name(a) if a else parsed_artist)
    from zhconv import convert as zh_convert

    clean_q = zh_convert(q, "zh-cn") if re.search(r"[\u4e00-\u9fff]", q) else q
    clean_a = _clean_artist_name(a) if a else ""
    return clean_q, clean_a


def _raw_lrclib_search(search_str: str) -> list[dict]:
    try:
        resp = httpx.get(
            "https://lrclib.net/api/search",
            params={"q": search_str.strip()},
            headers={"User-Agent": "LocalKTV/0.1 (Personal Karaoke Studio)"},
            timeout=10.0,
        )
        if resp.status_code != 200:
            return []
        return list(resp.json() or [])
    except Exception:
        return []


def _raw_netease_search_synced(query_str: str) -> list[LyricsSearchResult]:
    """Fallback Chinese synced LRC search via NetEase Cloud Music."""
    headers = {
        "Referer": "https://music.163.com",
        "User-Agent": "Mozilla/5.0",
    }
    try:
        r = httpx.get(
            "https://music.163.com/api/search/get/web",
            params={"s": query_str.strip(), "type": 1, "limit": 5},
            headers=headers,
            timeout=6.0,
        )
        if r.status_code != 200:
            return []
        songs = (r.json().get("result") or {}).get("songs") or []
    except Exception:
        return []

    out: list[LyricsSearchResult] = []
    for s in songs[:3]:
        sid = s.get("id")
        if not sid:
            continue
        try:
            lr = httpx.get(
                "https://music.163.com/api/song/lyric",
                params={"id": sid, "lv": 1, "tv": -1},
                headers=headers,
                timeout=6.0,
            )
            lrc_text = (lr.json().get("lrc") or {}).get("lyric") or ""
            if not lrc_text or not LRC_TIME_PATTERN.search(lrc_text):
                continue
            artists = s.get("artists") or []
            artist_name = str(artists[0].get("name") or "") if artists else ""
            album = s.get("album") or {}
            out.append(
                LyricsSearchResult(
                    id=1_000_000_000 + int(sid),
                    track_name=str(s.get("name") or ""),
                    artist_name=artist_name,
                    album_name=str(album.get("name") or "网易云同步歌词"),
                    duration=round(float(s.get("duration") or 0) / 1000.0, 1),
                    synced_lyrics=lrc_text,
                    plain_lyrics=None,
                )
            )
        except Exception:
            continue
    return out


def search_lrclib(
    query: str,
    artist: str = "",
    duration: Optional[float] = None,
) -> list[LyricsSearchResult]:
    """
    Search synced LRC lyrics on LRCLIB with:
    - Smart YouTube-title cleaning
    - Parallel Simplified + Traditional Chinese lookup (critical for Taiwan/HK songs like 花田錯!)
    - NetEase Cloud Music fallback if LRCLIB returns no synced results for CJK songs
    """
    clean_title, clean_artist = _extract_clean_query(query, artist)
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", f"{clean_title} {clean_artist}"))

    query_variants: list[str] = []
    artist_valid = clean_artist and clean_artist not in ("未知歌手", "本地音源")

    if artist_valid:
        query_variants.append(f"{clean_title} {clean_artist}")
    else:
        query_variants.append(clean_title)

    # Also query Traditional Chinese version in parallel (e.g. 花田错 -> 花田錯)
    if has_cjk:
        tw_title = zh_convert(clean_title, "zh-tw")
        tw_artist = zh_convert(clean_artist, "zh-tw") if artist_valid else ""
        tw_q = f"{tw_title} {tw_artist}".strip()
        if tw_q not in query_variants:
            query_variants.append(tw_q)

    # Run primary Simplified + Traditional queries in parallel
    raw_items: list[dict] = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(_raw_lrclib_search, q_str) for q_str in query_variants[:2]]
        for fut in futures:
            raw_items.extend(fut.result())

    # If still no synced lyrics found and we included artist, retry by title alone (both CN & TW)
    has_any_synced = any(item.get("syncedLyrics") for item in raw_items)
    if not has_any_synced and artist_valid:
        fallback_qs = [clean_title]
        if has_cjk:
            tw_t = zh_convert(clean_title, "zh-tw")
            if tw_t != clean_title:
                fallback_qs.append(tw_t)
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(_raw_lrclib_search, q_str) for q_str in fallback_qs]
            for fut in futures:
                raw_items.extend(fut.result())

    seen_ids: set[int] = set()
    results: list[LyricsSearchResult] = []
    for item in raw_items:
        item_id = int(item.get("id", 0))
        if item_id in seen_ids:
            continue
        seen_ids.add(item_id)
        results.append(
            LyricsSearchResult(
                id=item_id,
                track_name=str(item.get("trackName") or ""),
                artist_name=str(item.get("artistName") or ""),
                album_name=str(item.get("albumName") or ""),
                duration=float(item.get("duration") or 0.0),
                synced_lyrics=item.get("syncedLyrics"),
                plain_lyrics=item.get("plainLyrics"),
            )
        )

    # If still zero synced results for a CJK song, enrich with NetEase synced LRC fallback
    if has_cjk and not any(r.synced_lyrics for r in results):
        ne_q = f"{clean_title} {clean_artist}".strip() if artist_valid else clean_title
        results.extend(_raw_netease_search_synced(ne_q))

    # Prefer synced lyrics, non-live studio versions, and closest duration match
    def sort_key(r: LyricsSearchResult):
        has_synced = 0 if r.synced_lyrics else 1
        is_live = 1 if re.search(r"\blive\b|现场|演唱", r.track_name, re.IGNORECASE) else 0
        dur_diff = abs(r.duration - duration) if (duration and r.duration) else 999.0
        return (has_synced, is_live, dur_diff)

    results.sort(key=sort_key)
    return results[:20]


def fetch_best_lrclib_lyrics(
    title: str,
    artist: str = "",
    duration: float = 0.0,
) -> Optional[list[LyricLine]]:
    """Find the best synced LRC match from LRCLIB (supports Official MVs with long cinematic intros)."""
    clean_title, clean_artist = _extract_clean_query(title, artist)
    candidates = search_lrclib(clean_title, clean_artist, duration)

    for item in candidates:
        if not item.synced_lyrics:
            continue
        # Official MVs can be 15~90s longer than album audio due to plot intros/outros!
        if duration > 0 and item.duration > 0:
            if item.duration > duration + 20:
                continue
            if duration - item.duration > 95:
                continue
        parsed = parse_lrc(item.synced_lyrics, total_duration=max(duration, item.duration))
        if len(parsed) >= 3:
            return parsed

    return None


def _get_whisper_model(model_size: str):
    if model_size not in _WHISPER_CACHE:
        from faster_whisper import WhisperModel

        _WHISPER_CACHE[model_size] = WhisperModel(
            model_size,
            device="cpu",
            compute_type="int8",
        )
    return _WHISPER_CACHE[model_size]


def _load_audio_16k_mono(audio_path: Path, max_sec: Optional[float] = None) -> tuple[np.ndarray, float]:
    """
    Load WAV as 16kHz mono float32 numpy array directly via soundfile,
    bypassing PyAV/av.open compatibility issues in faster-whisper.
    """
    wav, sr = sf.read(str(audio_path), dtype="float32")
    mono = wav.mean(axis=1) if wav.ndim > 1 else wav
    if max_sec is not None:
        mono = mono[: min(len(mono), int(sr * max_sec))]
    dur = len(mono) / float(sr) if sr > 0 else 0.0
    if sr != 16000 and len(mono) > 1:
        n_out = int(round(len(mono) * 16000 / sr))
        mono = np.interp(
            np.linspace(0, len(mono) - 1, n_out),
            np.arange(len(mono)),
            mono,
        ).astype(np.float32)
    return mono.astype(np.float32, copy=False), dur


def transcribe_vocals_whisper(
    vocals_wav: Path,
    model_size: Optional[str] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> list[LyricLine]:
    """Run faster-whisper on separated vocals to generate word-level karaoke lyrics."""
    chosen_model = model_size or WHISPER_MODEL
    if progress_cb:
        progress_cb(10, "正在准备语音听写...")

    model = _get_whisper_model(chosen_model)

    if progress_cb:
        progress_cb(25, "正在听写逐字歌词...")

    audio_16k, total_dur = _load_audio_16k_mono(vocals_wav)
    total_dur = max(total_dur, 1.0)

    segments, _ = model.transcribe(
        audio_16k,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 400},
        condition_on_previous_text=False,
    )

    lines: list[LyricLine] = []

    for seg in segments:
        text = (seg.text or "").strip()
        if not text:
            continue
        words: list[WordTimestamp] = []
        if seg.words:
            for w in seg.words:
                w_text = w.word or ""
                if not w_text.strip():
                    continue
                words.append(
                    WordTimestamp(
                        word=w_text,
                        start=round(float(w.start), 3),
                        end=round(float(w.end), 3),
                    )
                )
        lines.append(
            LyricLine(
                start=round(float(seg.start), 3),
                end=round(float(seg.end), 3),
                text=text,
                words=words,
            )
        )
        if progress_cb:
            pct = min(98, 30 + int((seg.end / total_dur) * 68))
            progress_cb(pct, f"正在识别歌词时间轴 ({pct}%)...")

    if progress_cb:
        progress_cb(100, f"歌词识别完成，共 {len(lines)} 句")

    return lines


def _clean_for_align(s: str) -> str:
    s = zh_convert(s, "zh-cn").lower()
    return re.sub(r"[^\w\u4e00-\u9fff]+", "", s)


def _estimate_offset_via_whisper(
    sung_lines: list[LyricLine],
    vocals_wav: Path,
) -> Optional[float]:
    """
    Strictly align LRC lyric text to the EXACT timestamps where those words
    are sung in vocals.wav using faster-whisper-base on the first 100s.
    Completely immune to intro humming, opera vocalizations, ad-libs, or MV dialogue.
    """
    try:
        model = _get_whisper_model("base")
        audio_16k, _ = _load_audio_16k_mono(vocals_wav, max_sec=100.0)
        if len(audio_16k) < 16000 * 5:
            return None

        sample_text = " ".join(ln.text for ln in sung_lines[:8])
        is_cjk_song = bool(re.search(r"[\u4e00-\u9fff]", sample_text))

        # Hint prompt with first 8 lyric lines helps Whisper accurately transcribe stylized singing
        prompt_hint = " ".join(ln.text for ln in sung_lines[:8])
        segments, _ = model.transcribe(
            audio_16k,
            language=("zh" if is_cjk_song else "en"),
            initial_prompt=prompt_hint,
            word_timestamps=True,
            vad_filter=True,
            beam_size=3,
            temperature=0.0,
            condition_on_previous_text=True,
        )

        # Build fine-grained token/character timeline from recognized words
        words: list[tuple[str, float, float]] = []
        for seg in segments:
            if seg.words:
                for w in seg.words:
                    ct = _clean_for_align(w.word or "")
                    if not ct:
                        continue
                    w_st = float(w.start)
                    w_en = max(w_st + 0.02, float(w.end))
                    if is_cjk_song and len(ct) > 1:
                        dt = (w_en - w_st) / len(ct)
                        for i, ch in enumerate(ct):
                            words.append((ch, w_st + i * dt, w_st + (i + 1) * dt))
                    else:
                        words.append((ct, w_st, w_en))

        if len(words) < 6:
            return None

        # Match the first ~14 sung LRC lines against the recognized word/char stream
        deltas: list[tuple[float, float]] = []  # (delta_sec, weight)

        if is_cjk_song:
            char_stream: list[tuple[str, float]] = []
            for tok, st, en in words:
                if len(tok) == 1:
                    char_stream.append((tok, st))
                else:
                    dt = (en - st) / len(tok)
                    for i, ch in enumerate(tok):
                        char_stream.append((ch, st + i * dt))
            full_str = "".join(ch for ch, _ in char_stream)

            for ln in sung_lines[:14]:
                lt = _clean_for_align(ln.text)
                if len(lt) < 4:
                    continue
                L = len(lt)
                if len(full_str) < L:
                    continue
                best_r, best_pos = 0.0, -1
                for i in range(0, len(full_str) - L + 1):
                    r = SequenceMatcher(None, lt, full_str[i : i + L]).ratio()
                    if r > best_r:
                        best_r, best_pos = r, i
                if best_r >= 0.48 and best_pos >= 0:
                    w_time = char_stream[best_pos][1]
                    delta = w_time - ln.start
                    if -20.0 <= delta <= 80.0:
                        # Square similarity so 0.9-1.0 exact hits dominate fuzzy matches
                        deltas.append((delta, best_r * best_r))
        else:
            for ln in sung_lines[:14]:
                lt_words = [_clean_for_align(x) for x in ln.text.split() if _clean_for_align(x)]
                L = len(lt_words)
                if L < 2 or len(words) < L:
                    continue
                target_str = " ".join(lt_words)
                best_r, best_pos = 0.0, -1
                for i in range(0, len(words) - L + 1):
                    cand_str = " ".join(t for t, _, _ in words[i : i + L])
                    r = SequenceMatcher(None, target_str, cand_str).ratio()
                    if r > best_r:
                        best_r, best_pos = r, i
                if best_r >= 0.60 and best_pos >= 0:
                    w_time = words[best_pos][1]
                    delta = w_time - ln.start
                    if -20.0 <= delta <= 80.0:
                        deltas.append((delta, best_r * best_r))

        if not deltas:
            return None

        # Tight consensus clustering (+-0.45s): picks the exact delta agreed upon by multiple lyric lines
        best_delta = 0.0
        best_weight = 0.0
        for d, _ in deltas:
            inliers = [x for x in deltas if abs(x[0] - d) <= 0.45]
            w_sum = sum(x[1] for x in inliers)
            if w_sum > best_weight:
                best_weight = w_sum
                best_delta = statistics.median([x[0] for x in inliers])

        # Require confident consensus (at least ~2 strong matched lines)
        if best_weight >= 1.25:
            return round(best_delta, 2)
        return None
    except Exception:
        return None


def _estimate_offset_via_rms_fallback(
    sung_lines: list[LyricLine],
    vocals_wav: Path,
    min_shift_sec: float = -15.0,
    max_shift_sec: float = 75.0,
) -> float:
    """Fallback energy-envelope aligner used only if Whisper text alignment has no consensus."""
    try:
        wav, sr = sf.read(str(vocals_wav), dtype="float32")
    except Exception:
        return 0.0

    mono = wav.mean(axis=1) if wav.ndim > 1 else wav
    hop_sec = 0.05
    hop = max(1, int(sr * hop_sec))
    n_frames = len(mono) // hop
    if n_frames < 40:
        return 0.0

    frames = mono[: n_frames * hop].reshape(n_frames, hop)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    p95 = float(np.percentile(rms, 95))
    if p95 < 1e-4:
        return 0.0

    active = (rms > p95 * 0.18).astype(np.float32)

    lrc_end = max(ln.end for ln in sung_lines)
    lrc_frames = int(np.ceil((lrc_end + 10.0) / hop_sec))
    expected = np.zeros(lrc_frames, dtype=np.float32)
    onset_frames: list[tuple[int, bool, bool]] = []

    for idx, ln in enumerate(sung_lines):
        s_f = max(0, int(round(ln.start / hop_sec)))
        txt = ln.text.strip()
        cjk_count = len(re.findall(r"[\u4e00-\u9fff]", txt))
        est_dur = min(9.0, max(2.2, cjk_count * 0.38 + (len(txt) - cjk_count) * 0.11))
        e_sec = min(ln.end, ln.start + est_dur)
        e_f = min(lrc_frames, max(s_f + 10, int(round(e_sec / hop_sec))))
        expected[s_f:e_f] = 1.0
        gap_before = (ln.start - sung_lines[idx - 1].start) if idx > 0 else 99.0
        onset_frames.append((s_f, idx == 0, gap_before >= 8.0))

    signed_exp = np.where(expected > 0.5, 1.0, -0.85).astype(np.float32)
    signed_act = np.where(active > 0.5, 1.0, -1.0).astype(np.float32)

    def score_shift(shift: float) -> float:
        sf_off = int(round(shift / hop_sec))
        a_start = max(0, sf_off)
        e_start = max(0, -sf_off)
        length = min(n_frames - a_start, lrc_frames - e_start)
        if length < 100:
            return -1e9

        corr = (
            float(
                np.dot(
                    signed_act[a_start : a_start + length],
                    signed_exp[e_start : e_start + length],
                )
            )
            / length
        )

        onset_bonus = 0.0
        for s_f, is_first, is_after_gap in onset_frames:
            af = s_f + sf_off
            if af < 4 or af + 20 >= n_frames:
                continue
            after = float(active[af : af + 20].mean())
            if is_first:
                before = float(active[max(0, af - 16) : af].mean())
                onset_bonus += 0.15 * (after - before * 1.4)
            elif is_after_gap:
                before = float(active[max(0, af - 16) : af].mean())
                onset_bonus += 0.08 * (after - before * 1.3)

        return corr + onset_bonus - 0.0005 * abs(shift)

    best_coarse = 0.0
    best_score = -1e9
    for shift_ms in range(int(min_shift_sec * 1000), int(max_shift_sec * 1000) + 1, 200):
        sh = shift_ms / 1000.0
        sc = score_shift(sh)
        if sc > best_score:
            best_score = sc
            best_coarse = sh

    best_shift = best_coarse
    fine_min = int(max(min_shift_sec, best_coarse - 1.0) * 1000)
    fine_max = int(min(max_shift_sec, best_coarse + 1.0) * 1000)
    for shift_ms in range(fine_min, fine_max + 1, 50):
        sh = shift_ms / 1000.0
        sc = score_shift(sh)
        if sc > best_score:
            best_score = sc
            best_shift = sh

    return round(best_shift, 2)


def estimate_lyrics_offset(
    lines: list[LyricLine],
    vocals_wav: Path,
    min_shift_sec: float = -15.0,
    max_shift_sec: float = 75.0,
) -> float:
    """
    Estimate the exact timing shift (in seconds) needed so LRC lyrics align with
    actual sung words in vocals.wav:
    1) Primary: Whisper word-level text-anchored consensus alignment (immune to intro humming/dialogue).
    2) Fallback: Full-song vocal-mask cross-correlation.
    """
    if not lines or not vocals_wav.exists():
        return 0.0

    sung_lines = [
        ln
        for ln in lines
        if ln.text.strip()
        and not ln.text.strip().startswith("♪")
        and not re.match(r"^(作词|作曲|编曲|制作人|演唱|词|曲|专辑)\s*[:：]", ln.text.strip())
    ]
    if not sung_lines:
        return 0.0

    whisper_offset = _estimate_offset_via_whisper(sung_lines, vocals_wav)
    if whisper_offset is not None:
        return whisper_offset

    return _estimate_offset_via_rms_fallback(
        sung_lines, vocals_wav, min_shift_sec=min_shift_sec, max_shift_sec=max_shift_sec
    )

