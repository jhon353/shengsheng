import type {
  HealthInfo,
  JobStatus,
  LyricsSearchResult,
  MvSearchCandidate,
  RecordingMetadata,
  ReverbPreset,
  SongMetadata,
  SongSuggestion,
  SongSummary,
} from "../types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) detail = String(data.detail);
    } catch {
      // ignore json parse failure
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthInfo>("/api/health"),

  listSongs: () => request<SongSummary[]>("/api/songs"),
  getSong: (songId: string) => request<SongMetadata>(`/api/songs/${songId}`),
  deleteSong: (songId: string) =>
    request<{ ok: boolean }>(`/api/songs/${songId}`, { method: "DELETE" }),

  createDemoSong: () =>
    request<SongMetadata>("/api/songs/demo", { method: "POST" }),

  suggestSongs: (q: string, limit = 6) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    return request<SongSuggestion[]>(`/api/search/suggest?${params.toString()}`);
  },

  searchMv: (q: string, limit = 8) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    return request<MvSearchCandidate[]>(`/api/search/mv?${params.toString()}`);
  },

  importUrl: (payload: {
    url: string;
    title?: string;
    artist?: string;
    lyrics_mode: "auto" | "whisper" | "lrclib" | "none";
    keep_mv?: boolean;
  }) =>
    request<JobStatus>("/api/songs/import-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  uploadSong: (form: FormData) =>
    request<JobStatus>("/api/songs/upload", {
      method: "POST",
      body: form,
    }),

  getJob: (jobId: string) => request<JobStatus>(`/api/jobs/${jobId}`),
  listJobs: () => request<JobStatus[]>("/api/jobs"),

  getSongLrc: (songId: string) =>
    request<{ lrc: string }>(`/api/songs/${songId}/lrc`),

  updateLyrics: (
    songId: string,
    payload: { lrc_text: string; source: "manual" | "lrclib" }
  ) =>
    request<SongMetadata>(`/api/songs/${songId}/lyrics`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  updateLyricsOffset: (songId: string, offset: number) =>
    request<SongMetadata>(`/api/songs/${songId}/lyrics/offset`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ offset }),
    }),

  autoAlignLyrics: (songId: string) =>
    request<SongMetadata>(`/api/songs/${songId}/lyrics/auto-align`, {
      method: "POST",
    }),

  triggerWhisperLyrics: (songId: string) =>
    request<JobStatus>(`/api/songs/${songId}/lyrics/whisper`, {
      method: "POST",
    }),

  searchLyrics: (q: string, artist = "", duration?: number) => {
    const params = new URLSearchParams({ q });
    if (artist) params.set("artist", artist);
    if (duration && duration > 0) params.set("duration", String(Math.round(duration)));
    return request<LyricsSearchResult[]>(`/api/lyrics/search?${params.toString()}`);
  },

  songAudioUrl: (
    songId: string,
    track: "accompaniment" | "vocals" | "original" | "cover" | "video"
  ) => `/api/songs/${songId}/audio/${track}`,

  mixSong: (
    songId: string,
    params: {
      vocalBlob: Blob;
      title: string;
      startOffsetSec: number;
      offsetMs: number;
      vocalGain: number;
      accompGain: number;
      reverbPreset: ReverbPreset;
      trimToVocal?: boolean;
    }
  ) => {
    const form = new FormData();
    const mime = (params.vocalBlob.type || "").toLowerCase();
    const ext = mime.includes("mp4") || mime.includes("aac")
      ? "m4a"
      : mime.includes("webm")
      ? "webm"
      : mime.includes("ogg")
      ? "ogg"
      : "wav";
    form.append("vocal_file", params.vocalBlob, `vocal.${ext}`);
    form.append("title", params.title);
    form.append("start_offset_sec", String(params.startOffsetSec));
    form.append("offset_ms", String(params.offsetMs));
    form.append("vocal_gain", String(params.vocalGain));
    form.append("accomp_gain", String(params.accompGain));
    form.append("reverb_preset", params.reverbPreset);
    form.append("trim_to_vocal", String(params.trimToVocal ?? true));
    return request<RecordingMetadata>(`/api/songs/${songId}/mix`, {
      method: "POST",
      body: form,
    });
  },

  listRecordings: () => request<RecordingMetadata[]>("/api/recordings"),
  deleteRecording: (recId: string) =>
    request<{ ok: boolean }>(`/api/recordings/${recId}`, { method: "DELETE" }),
  recordingAudioUrl: (recId: string, download = false) =>
    `/api/recordings/${recId}/audio${download ? "?download=true" : ""}`,
};
