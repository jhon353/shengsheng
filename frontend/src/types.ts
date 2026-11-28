export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  words: WordTimestamp[];
}

export type LyricsSource = "none" | "lrclib" | "whisper" | "manual" | "demo";
export type ReverbPreset = "dry" | "studio" | "ktv" | "hall";

export interface SongSummary {
  id: string;
  title: string;
  artist: string;
  source_type: "url" | "upload" | "demo";
  source_url?: string | null;
  duration: number;
  has_cover: boolean;
  has_video?: boolean;
  lyrics_source: LyricsSource;
  lyrics_count: number;
  created_at: string;
}

export interface SongMetadata {
  id: string;
  title: string;
  artist: string;
  source_type: "url" | "upload" | "demo";
  source_url?: string | null;
  duration: number;
  has_cover: boolean;
  has_video?: boolean;
  has_vocals: boolean;
  has_accompaniment: boolean;
  lyrics_source: LyricsSource;
  lyrics_offset?: number;
  lyrics: LyricLine[];
  created_at: string;
}

export interface JobStatus {
  id: string;
  stage:
    | "queued"
    | "downloading"
    | "converting"
    | "separating"
    | "lyrics"
    | "encoding"
    | "done"
    | "error";
  progress: number;
  message: string;
  song_id?: string | null;
  title?: string | null;
  error?: string | null;
}

export interface LyricsSearchResult {
  id: number;
  track_name: string;
  artist_name: string;
  album_name: string;
  duration: number;
  synced_lyrics?: string | null;
  plain_lyrics?: string | null;
}

export interface RecordingMetadata {
  id: string;
  song_id: string;
  song_title: string;
  song_artist: string;
  title: string;
  duration: number;
  offset_ms: number;
  vocal_gain: number;
  accomp_gain: number;
  reverb_preset: ReverbPreset;
  created_at: string;
}

export interface HealthInfo {
  status: string;
  ffmpeg: boolean;
  ffmpeg_path: string;
  device: string;
  songs_count: number;
  recordings_count: number;
}

export interface CapturedTake {
  song: SongMetadata;
  vocalBlob: Blob;
  startOffsetSec: number;
  durationSec: number;
}

export interface MvSearchCandidate {
  id: string;
  url: string;
  title: string;
  channel: string;
  duration: number;
  view_count: number;
  thumbnail: string;
  quality_score: number;
  match_rate?: number;
  badges: string[];
  reason: string;
  resolved_query?: string | null;
}

export interface SongSuggestion {
  query: string;
  title: string;
  artist: string;
  source: "music" | "youtube";
}
