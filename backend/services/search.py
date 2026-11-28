from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
import math
import re
import statistics
import httpx
import yt_dlp
from zhconv import convert as zh_convert

from models import MvSearchCandidate, SongSuggestion

# Strictly require "Official" / "官方" — bare "MV" alone is NOT treated as official!
STRICT_OFFICIAL_MV_RE = re.compile(
    r"(official\s*(music\s*)?video|official\s*mv|官方\s*mv|官方完整版|官方版|正式版\s*mv)",
    re.IGNORECASE,
)
OFFICIAL_AUDIO_RE = re.compile(
    r"(official\s*audio|studio\s*version|官方音频)",
    re.IGNORECASE,
)
OFFICIAL_CHANNEL_RE = re.compile(
    r"(vevo$|-\s*topic$|official|records?|music$|杰威尔|华纳|滚石|福茂|英皇|环球|索尼|海蝶|相信音乐|太合|亚神|爱贝克思|丰华|新力)",
    re.IGNORECASE,
)
PROMO_OR_FANEDIT_RE = re.compile(
    r"(宣传版|预告|片段|剪辑|混剪|稀有|修复|饭制|自制|画画版|你有看过吗|高潮版|副歌|试听|解说|teaser|trailer|preview|fan\s*made|fanmade|\bamv\b|\bmad\b|short\s*ver)",
    re.IGNORECASE,
)
NOISE_RE = re.compile(
    r"(cover|翻唱|reaction|karaoke|instrumental|伴奏|消音|slowed|reverb|nightcore|8d\s*audio|piano|guitar|钢琴|吉他|教学|教程|mashup|remix|dj版|加速版|变速|shorts|tiktok|抖音)",
    re.IGNORECASE,
)
LYRIC_REUPLOAD_RE = re.compile(
    r"(歌词版|动态歌词|纯享|无损音乐|flac|lyrics?|pinyin|english\s*sub)",
    re.IGNORECASE,
)
LIVE_RE = re.compile(r"(\blive\b|演唱会|concert|现场|音乐节|unplugged|acoustic)", re.IGNORECASE)

SUGGEST_NOISE_RE = re.compile(
    r"(伴奏|ktv|钢琴|piano|guitar|吉他|教学|教程|cover|翻唱|remix|和訳|拼音|lyrics?|concert|演唱会|换盆|盆栽|修剪|怎么养|mv$|官方mv$)",
    re.IGNORECASE,
)
ORIG_ARTIST_HINT_RE = re.compile(r"原唱[:：\s]*([^\]\)）】\s]+)")
COVER_TAG_RE = re.compile(r"[\(\[（【].*?(piano|钢琴|轻音乐|纯音乐|翻唱|cover|live|国|粤|原唱|ver).*?[\)\]）】]", re.IGNORECASE)


def _clean_suggest_song_name(raw_name: str) -> tuple[str, str]:
    """Strip '(Piano Ver.)' / '[原唱: 周杰伦]' from music suggest titles, rescuing original artist if mentioned."""
    hint_artist = ""
    m = ORIG_ARTIST_HINT_RE.search(raw_name)
    if m:
        hint_artist = m.group(1).strip()
    cleaned = COVER_TAG_RE.sub("", raw_name).strip()
    cleaned = re.sub(r"\s*[\(\（](?:国|粤|國|粵|Taylor's Version)[\)\）]\s*$", "", cleaned, flags=re.IGNORECASE).strip()
    return cleaned or raw_name.strip(), hint_artist


def suggest_song_queries(query: str, limit: int = 6) -> list[SongSuggestion]:
    """
    Fast (~0.2-0.4s) song autocomplete combining NetEase pure-music suggest and
    YouTube Chinese suggest so partial song titles expand cleanly.
    """
    clean_q = query.strip()
    if len(clean_q) < 1:
        return []

    q_norm = _norm(clean_q)

    def _fetch_music163() -> list[SongSuggestion]:
        out: list[SongSuggestion] = []
        try:
            resp = httpx.get(
                "https://music.163.com/api/search/suggest/web",
                params={"s": clean_q},
                headers={
                    "Referer": "https://music.163.com",
                    "User-Agent": "Mozilla/5.0",
                },
                timeout=2.5,
            )
            if resp.status_code != 200:
                return []
            songs = (resp.json().get("result") or {}).get("songs") or []
            for s in songs:
                raw_name = str(s.get("name") or "").strip()
                if not raw_name:
                    continue
                is_cover_ver = bool(COVER_TAG_RE.search(raw_name))
                song_name, rescued_artist = _clean_suggest_song_name(raw_name)
                if not song_name or "/" in song_name:
                    continue
                raw_artist = ""
                artists = s.get("artists") or []
                if artists and isinstance(artists[0], dict):
                    raw_artist = str(artists[0].get("name") or "").strip()

                # Only trust 163's artist if it wasn't a piano/cover bootleg OR matches user's query
                artist = rescued_artist
                if not artist and raw_artist and not is_cover_ver:
                    # Keep artist if user typed artist or it's an English/well-known match
                    if not re.search(r"钢琴|轻音乐|翻唱|音屿|蛋宝|赵乃吉|李风风|林知微", raw_artist):
                        artist = raw_artist

                full_q = f"{artist} {song_name}".strip() if artist else song_name
                out.append(
                    SongSuggestion(
                        query=full_q,
                        title=song_name,
                        artist=artist,
                        source="music",
                    )
                )
        except Exception:
            return []
        return out

    def _fetch_yt_suggest() -> list[SongSuggestion]:
        out: list[SongSuggestion] = []
        try:
            resp = httpx.get(
                "https://suggestqueries.google.com/complete/search",
                params={
                    "client": "firefox",
                    "ds": "yt",
                    "hl": "zh-CN",
                    "gl": "TW",
                    "q": clean_q,
                },
                timeout=2.5,
            )
            if resp.status_code != 200:
                return []
            items = resp.json()[1] if isinstance(resp.json(), list) and len(resp.json()) > 1 else []
            for text in items:
                s = str(text or "").strip()
                if not s or SUGGEST_NOISE_RE.search(s):
                    continue
                if len(s) > 36:
                    continue
                out.append(SongSuggestion(query=s, title=s, artist="", source="youtube"))
        except Exception:
            return []
        return out

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_m = pool.submit(_fetch_music163)
        f_y = pool.submit(_fetch_yt_suggest)
        music_items = f_m.result()
        yt_items = f_y.result()

    # Merge & deduplicate (prefer music suggestions first, then clean YouTube completions)
    merged: list[SongSuggestion] = []
    seen_keys: set[str] = set()

    for item in music_items + yt_items:
        norm_title = _norm(item.title)
        norm_q = _norm(item.query)
        # Skip if totally unrelated to what user typed
        q_tokens = [t for t in re.split(r"[\s,，]+", q_norm) if t]
        if q_tokens and not any(t in norm_q for t in q_tokens):
            continue
        key = norm_title if item.source == "music" else norm_q
        if key in seen_keys:
            continue
        seen_keys.add(key)
        merged.append(item)
        if len(merged) >= limit:
            break

    return merged


def _auto_expand_partial_query(clean_q: str) -> str:
    """
    If the user hit Enter on an incomplete song title (e.g. '不能说的' or 'blank sp'),
    use fast music suggest to expand it to the full song name before querying YouTube.
    """
    q_norm = _norm(clean_q)
    tokens = [t for t in re.split(r"[\s,，]+", q_norm) if t]
    if not tokens:
        return clean_q

    suggestions = suggest_song_queries(clean_q, limit=4)
    if not suggestions:
        return clean_q

    # Prefer a pure-music suggestion whose title strictly extends the user's partial input
    last_tok = tokens[-1]
    for sug in suggestions:
        if sug.source != "music":
            continue
        t_norm = _norm(sug.title)
        q_s_norm = _norm(sug.query)
        # Case 1: single partial prefix like '不能说的' -> '不能说的秘密', 'blank sp' -> 'blank space'
        if t_norm.startswith(q_norm) and len(t_norm) > len(q_norm):
            return sug.query
        # Case 2: artist + partial title like '陈奕迅 好久' -> '陈奕迅 好久不见'
        if len(tokens) >= 2 and t_norm.startswith(last_tok) and len(t_norm) > len(last_tok):
            # Preserve user's artist prefix if suggestion lacked it
            if tokens[0] not in q_s_norm:
                return f"{clean_q.split()[0]} {sug.title}"
            return sug.query

    return clean_q


def _norm(text: str) -> str:
    """Normalize Simplified/Traditional Chinese to Simplified lowercase."""
    if not text:
        return ""
    return zh_convert(text, "zh-cn").lower().strip()


def _format_views(count: int) -> str:
    if count <= 0:
        return "未知播放"
    if count >= 100_000_000:
        return f"{count / 100_000_000:.1f} 亿次播放"
    if count >= 10_000:
        return f"{count / 10_000:.0f} 万次播放"
    return f"{count} 次播放"


def _pick_thumbnail(entry: dict) -> str:
    thumbs = entry.get("thumbnails") or []
    if thumbs:
        for t in reversed(thumbs):
            url = t.get("url")
            if url:
                return str(url)
    vid = entry.get("id") or ""
    if vid:
        return f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return ""


def _strip_punct(text: str) -> str:
    return re.sub(r"[^\w\u4e00-\u9fff]+", "", text)


def _token_match_ratio(token: str, target: str) -> float:
    """Return 0.0..1.0 match ratio of a single normalized token inside target string."""
    tok = _strip_punct(token)
    tgt = _strip_punct(target)
    if not tok:
        return 1.0
    if not tgt:
        return 0.0
    if tok in tgt:
        return 1.0

    # For short tokens (<= 4 chars), require exact substring match so partial overlap doesn't fake 90%
    if len(tok) <= 4:
        # Check ordered character overlap strictly against length
        matched = sum(1 for ch in tok if ch in tgt)
        return matched / len(tok)

    # For longer tokens, check best sliding-window similarity against target
    win = len(tok)
    best = 0.0
    step = 1
    for i in range(0, max(1, len(tgt) - win + 1), step):
        seg = tgt[i : i + win + 2]
        r = SequenceMatcher(None, tok, seg).ratio()
        if r > best:
            best = r
            if best >= 0.98:
                break
    return best


def compute_song_match_rate(
    effective_query: str,
    raw_title: str,
    raw_channel: str,
) -> float:
    """
    Compute strict 0.0..1.0 match rate between the searched song query and an MV candidate.
    Requires BOTH:
      1) overall query tokens (artist + song) matching in (title + channel)
      2) song-title tokens (tokens not solely from channel) matching in MV title itself
    """
    q_norm = _norm(effective_query)
    title_norm = _norm(raw_title)
    channel_norm = _norm(raw_channel)
    combined_norm = f"{title_norm} {channel_norm}"

    tokens = [
        _strip_punct(tok)
        for tok in re.split(r"[\s,，、\-《》【】\(\)\[\]\"'·]+", q_norm)
        if _strip_punct(tok)
    ]
    if not tokens:
        return 0.0

    # 1) Overall character-weighted match rate across title + channel
    total_chars = sum(len(t) for t in tokens)
    overall_matched = sum(len(t) * _token_match_ratio(t, combined_norm) for t in tokens)
    overall_rate = overall_matched / max(1, total_chars)

    # 2) Song-title-specific match rate inside the MV title itself
    song_tokens = [t for t in tokens if _token_match_ratio(t, channel_norm) < 0.9]
    if not song_tokens:
        song_tokens = [tokens[-1]]

    song_chars = sum(len(t) for t in song_tokens)
    song_matched = sum(len(t) * _token_match_ratio(t, title_norm) for t in song_tokens)
    song_rate = song_matched / max(1, song_chars)

    return min(overall_rate, song_rate)


def _estimate_ref_duration(entries: list[dict]) -> float:
    """Estimate normal full-song duration from top-viewed candidates."""
    durs = [
        float(e.get("duration") or 0)
        for e in sorted(
            entries,
            key=lambda x: int(x.get("view_count") or 0),
            reverse=True,
        )[:6]
        if 140 <= float(e.get("duration") or 0) <= 450
    ]
    if not durs:
        return 0.0
    return float(statistics.median(durs))


def _score_candidate(
    entry: dict,
    query_norm: str,
    tokens: list[str],
    ref_duration: float,
    max_views: int,
    search_rank: int = 99,
) -> tuple[float, list[str], str]:
    raw_title = str(entry.get("title") or "")
    raw_channel = str(entry.get("channel") or entry.get("uploader") or "")
    title = _norm(raw_title)
    channel = _norm(raw_channel)
    combined = f"{title} {channel}"

    duration = float(entry.get("duration") or 0)
    raw_views = entry.get("view_count")
    has_views = raw_views is not None and int(raw_views) > 0
    views = int(raw_views) if has_views else 0

    score = 0.0
    badges: list[str] = []
    reasons: list[str] = []

    is_topic = raw_channel.endswith("- Topic")
    is_vevo = channel.endswith("vevo")
    is_artist_channel = len(tokens) >= 2 and tokens[0] in channel and (not has_views or views >= 100_000)
    is_official_channel = (
        is_topic
        or is_vevo
        or is_artist_channel
        or (bool(OFFICIAL_CHANNEL_RE.search(channel)) and (not has_views or views >= 200_000))
    )
    is_strict_official_mv = bool(STRICT_OFFICIAL_MV_RE.search(title))
    is_official_audio = bool(OFFICIAL_AUDIO_RE.search(title)) or is_topic
    is_promo_edit = bool(PROMO_OR_FANEDIT_RE.search(title))
    is_lyric_reupload = bool(LYRIC_REUPLOAD_RE.search(title)) and not (
        is_strict_official_mv or is_official_audio or is_official_channel
    )
    is_live = bool(LIVE_RE.search(title))

    user_wants_live = bool(LIVE_RE.search(query_norm))
    user_wants_noise = bool(NOISE_RE.search(query_norm))

    # 1. Official MV / Official Audio / Official Channel authority (highest weight)
    if is_strict_official_mv and (not has_views or views >= 50_000 or is_official_channel):
        score += 44.0
        badges.append("官方 MV")
        reasons.append("YouTube 官方完整 MV")
    elif is_strict_official_mv:
        score += 10.0
    elif is_official_audio and (not has_views or views >= 50_000 or is_topic or is_artist_channel):
        score += 36.0
        badges.append("官方音源")
        reasons.append("官方录音室原版音频")

    if is_artist_channel:
        score += 34.0
        if "官方 MV" not in badges and "官方音源" not in badges:
            badges.append("歌手官方频道")
            reasons.append("歌手官方频道原版")
    elif is_official_channel:
        score += 22.0
        if "官方 MV" not in badges and "官方音源" not in badges:
            badges.append("官方频道")

    # Small boost for YouTube's own #1/#2 natural search rank
    if search_rank == 0:
        score += 10.0
    elif search_rank == 1:
        score += 5.0

    # 2. Song Completeness check against median full-song duration
    if ref_duration > 0:
        ratio = duration / ref_duration
        if ratio < 0.78:
            # Truncated / promo / teaser clip
            score -= 60.0
        elif ratio > 1.45:
            # Extended medley / concert talk / loop
            score -= 28.0
        elif 0.85 <= ratio <= 1.28:
            score += 16.0
            badges.append("完整版")
    else:
        if 160 <= duration <= 390:
            score += 10.0
        elif duration < 130:
            score -= 25.0

    # 3. YouTube View Count Authority (only penalize low views when view_count is actually known!)
    if has_views:
        if views >= 10_000:
            view_pts = min(46.0, max(0.0, (math.log10(views) - 2.6) * 7.2))
            score += view_pts
            if max_views >= 500_000 and views >= max_views * 0.25:
                score += 18.0
            elif max_views >= 1_000_000 and views < max_views * 0.01:
                score -= 25.0
            if views >= 1_000_000:
                reasons.append(_format_views(views))
        else:
            score -= 28.0
    else:
        # Neutral baseline when YouTube flat search omits view_count
        score += 22.0

    # 4. Simplified-Traditional tolerant keyword relevance
    if tokens:
        matched_combined = sum(1 for tok in tokens if tok in combined)
        matched_title = sum(1 for tok in tokens if tok in title)
        score += (matched_combined / len(tokens)) * 16.0
        score += (matched_title / len(tokens)) * 14.0
        if matched_title == 0:
            score -= 45.0
        elif len(tokens) >= 2 and tokens[-1] not in title:
            # Last token is usually the song title (e.g. "周杰伦 晴天" -> "晴天")
            score -= 38.0

    # 5. Strong penalties for promos, fan-edits, covers, lyric re-uploads, live bootlegs
    if is_promo_edit:
        score -= 48.0
    if not user_wants_noise and NOISE_RE.search(title):
        score -= 45.0
    if is_lyric_reupload:
        score -= 16.0
    if not user_wants_live and is_live:
        score -= 18.0

    if not reasons:
        reasons.append(f"YouTube · {_format_views(views)}")

    uniq_badges = list(dict.fromkeys(badges))[:3]
    return score, uniq_badges, " · ".join(reasons[:2])


def search_best_mvs(query: str, limit: int = 1) -> list[MvSearchCandidate]:
    """
    Search YouTube in parallel for Official Music Videos & Official Audio masters,
    strongly prioritizing official artist/label releases and full song completeness.
    Automatically completes partial song titles (e.g. '不能说的' -> '不能说的秘密').
    """
    clean_q = query.strip()
    if not clean_q:
        return []

    expanded_q = _auto_expand_partial_query(clean_q)
    effective_q = expanded_q or clean_q
    was_expanded = _norm(effective_q) != _norm(clean_q)

    query_norm = _norm(effective_q)
    tokens = [tok for tok in re.split(r"[\s,，、\-《》【】]+", query_norm) if len(tok) >= 1]

    opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": True,
        "skip_download": True,
        "socket_timeout": 15,
    }

    def _run_search(expr: str) -> list[dict]:
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(expr, download=False)
                return list(info.get("entries") or [])
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_mv = pool.submit(_run_search, f"ytsearch10:{effective_q} Official MV")
        f_audio = pool.submit(_run_search, f"ytsearch8:{effective_q} Official Audio")
        mv_entries = f_mv.result()
        audio_entries = f_audio.result()

    # Deduplicate while preserving the richer metadata (view_count/channel) and best rank
    entry_map: dict[str, tuple[int, dict]] = {}
    for rank, entry in enumerate(mv_entries):
        vid = str(entry.get("id") or "").strip()
        dur = float(entry.get("duration") or 0)
        if not vid or dur < 60 or dur > 600:
            continue
        entry_map[vid] = (rank, entry)

    for rank, entry in enumerate(audio_entries):
        vid = str(entry.get("id") or "").strip()
        dur = float(entry.get("duration") or 0)
        if not vid or dur < 60 or dur > 600:
            continue
        if vid not in entry_map:
            entry_map[vid] = (rank + 2, entry)
        else:
            prev_rank, prev = entry_map[vid]
            if not prev.get("view_count") and entry.get("view_count"):
                entry_map[vid] = (prev_rank, entry)

    if not entry_map:
        return []

    unique_entries = [item[1] for item in entry_map.values()]
    ref_duration = _estimate_ref_duration(unique_entries)
    max_views = max((int(e.get("view_count") or 0) for e in unique_entries), default=0)

    scored: list[tuple[float, MvSearchCandidate]] = []
    for vid, (rank, entry) in entry_map.items():
        match_rate = compute_song_match_rate(
            effective_q,
            str(entry.get("title") or ""),
            str(entry.get("channel") or entry.get("uploader") or ""),
        )
        # Strict >= 90% song-title match threshold: never recommend unrelated MVs!
        if match_rate < 0.90:
            continue

        raw_score, badges, reason = _score_candidate(
            entry, query_norm, tokens, ref_duration, max_views, search_rank=rank
        )
        url = str(entry.get("url") or f"https://www.youtube.com/watch?v={vid}")
        if not url.startswith("http"):
            url = f"https://www.youtube.com/watch?v={vid}"

        # Normalize score (typical official full MV scores ~110..150 -> display 88..99)
        display_score = int(max(60, min(99, round(50 + raw_score * 0.35))))

        candidate = MvSearchCandidate(
            id=vid,
            url=url,
            title=str(entry.get("title") or "未命名视频"),
            channel=str(entry.get("channel") or entry.get("uploader") or "未知频道"),
            duration=round(float(entry.get("duration") or 0), 1),
            view_count=int(entry.get("view_count") or 0),
            thumbnail=_pick_thumbnail(entry),
            quality_score=display_score,
            match_rate=int(round(match_rate * 100)),
            badges=badges,
            reason=reason,
            resolved_query=(effective_q if was_expanded else None),
        )
        scored.append((raw_score, candidate))

    scored.sort(key=lambda item: item[0], reverse=True)
    results = [item[1] for item in scored[:limit]]

    if results:
        if "官方首选" not in results[0].badges and "官方 MV" not in results[0].badges:
            results[0].badges = ["YouTube 优选", *results[0].badges][:3]

    return results
