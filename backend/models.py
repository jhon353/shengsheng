from typing import Literal, Optional
from pydantic import BaseModel, Field


class WordTimestamp(BaseModel):
    word: str
    start: float
    end: float


class LyricLine(BaseModel):
    start: float
    end: float
    text: str
    words: list[WordTimestamp] = Field(default_factory=list)


class SongMetadata(BaseModel):
    id: str
    title: str
    artist: str = "未知歌手"
    source_type: Literal["url", "upload", "demo"] = "upload"
    source_url: Optional[str] = None
    duration: float = 0.0
    has_cover: bool = False
    has_video: bool = False
    has_vocals: bool = True
    has_accompaniment: bool = True
    lyrics_source: Literal["none", "lrclib", "whisper", "manual", "demo"] = "none"
    lyrics_offset: float = 0.0
    lyrics: list[LyricLine] = Field(default_factory=list)
    created_at: str


class SongSummary(BaseModel):
    id: str
    title: str
    artist: str
    source_type: Literal["url", "upload", "demo"]
    source_url: Optional[str] = None
    duration: float
    has_cover: bool
    has_video: bool = False
    lyrics_source: Literal["none", "lrclib", "whisper", "manual", "demo"]
    lyrics_count: int
    created_at: str


class JobStatus(BaseModel):
    id: str
    stage: Literal[
        "queued",
        "downloading",
        "converting",
        "separating",
        "lyrics",
        "encoding",
        "done",
        "error",
    ]
    progress: int = 0  # 0..100
    message: str = ""
    song_id: Optional[str] = None
    title: Optional[str] = None
    error: Optional[str] = None


class ImportUrlRequest(BaseModel):
    url: str
    title: Optional[str] = None
    artist: Optional[str] = None
    lyrics_mode: Literal["auto", "whisper", "lrclib", "none"] = "auto"
    whisper_model: Optional[str] = None
    keep_mv: bool = False


class MvSearchCandidate(BaseModel):
    id: str
    url: str
    title: str
    channel: str
    duration: float = 0.0
    view_count: int = 0
    thumbnail: str = ""
    quality_score: int = 80
    match_rate: int = 100
    badges: list[str] = Field(default_factory=list)
    reason: str = ""
    resolved_query: Optional[str] = None


class SongSuggestion(BaseModel):
    query: str
    title: str
    artist: str = ""
    source: Literal["music", "youtube"] = "music"


class LyricsUpdateRequest(BaseModel):
    lrc_text: Optional[str] = None
    lines: Optional[list[LyricLine]] = None
    source: Literal["manual", "lrclib", "whisper"] = "manual"
    auto_align: bool = True


class LyricsOffsetUpdateRequest(BaseModel):
    offset: float


class LyricsSearchResult(BaseModel):
    id: int
    track_name: str
    artist_name: str
    album_name: str = ""
    duration: float = 0.0
    synced_lyrics: Optional[str] = None
    plain_lyrics: Optional[str] = None


class RecordingMetadata(BaseModel):
    id: str
    song_id: str
    song_title: str
    song_artist: str
    title: str
    duration: float = 0.0
    offset_ms: int = 0
    vocal_gain: float = 1.0
    accomp_gain: float = 0.85
    reverb_preset: Literal["dry", "studio", "ktv", "hall"] = "ktv"
    created_at: str
