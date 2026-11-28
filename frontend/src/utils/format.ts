import type { LyricsSource, ReverbPreset } from "../types";

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export const LYRICS_SOURCE_LABELS: Record<LyricsSource, { label: string; color: string }> = {
  whisper: { label: "逐字歌词", color: "bg-teal-500/15 text-teal-300 border-teal-500/30" },
  lrclib: { label: "同步歌词", color: "bg-sky-500/15 text-sky-300 border-sky-500/30" },
  manual: { label: "自定义歌词", color: "bg-white/10 text-zinc-300 border-white/15" },
  demo: { label: "示范曲", color: "bg-teal-500/15 text-teal-300 border-teal-500/30" },
  none: { label: "暂无歌词", color: "bg-white/5 text-zinc-500 border-white/10" },
};

export const REVERB_PRESETS: Array<{
  id: ReverbPreset;
  name: string;
  desc: string;
}> = [
  { id: "dry", name: "原声", desc: "清澈自然，保留本色" },
  { id: "studio", name: "录音棚", desc: "柔和细腻，人声贴耳" },
  { id: "ktv", name: "KTV", desc: "经典混响，轻松好唱" },
  { id: "hall", name: "音乐厅", desc: "通透开阔，现场空间感" },
];
