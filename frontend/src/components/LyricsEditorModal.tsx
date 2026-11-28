import React, { useEffect, useState } from "react";
import { Check, Loader2, Mic, Search, X } from "lucide-react";
import { api } from "../api/client";
import type { JobStatus, LyricsSearchResult, SongMetadata } from "../types";
import { formatTime } from "../utils/format";

interface Props {
  open: boolean;
  song: SongMetadata;
  onClose: () => void;
  onSongUpdated: (song: SongMetadata) => void;
  onJobStarted: (job: JobStatus) => void;
}

export const LyricsEditorModal: React.FC<Props> = ({
  open,
  song,
  onClose,
  onSongUpdated,
  onJobStarted,
}) => {
  const [tab, setTab] = useState<"search" | "edit">("search");
  const [query, setQuery] = useState(song.title);
  const [artist, setArtist] = useState(
    song.artist === "未知歌手" || song.artist === "本地音源" ? "" : song.artist
  );
  const [results, setResults] = useState<LyricsSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const [lrcText, setLrcText] = useState("");
  const [saving, setSaving] = useState(false);
  const [whisperStarting, setWhisperStarting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery(song.title);
    setMsg(null);
    api
      .getSongLrc(song.id)
      .then((res) => setLrcText(res.lrc))
      .catch(() => {});
  }, [open, song.id, song.title]);

  if (!open) return null;

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setMsg(null);
    try {
      const list = await api.searchLyrics(query.trim(), artist.trim(), song.duration);
      setResults(list);
      if (list.length === 0) {
        setMsg("未找到匹配歌词，可以简化歌名再搜，或点击上方「语音听写逐字歌词」。");
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "搜索失败");
    } finally {
      setSearching(false);
    }
  };

  const applySearchResult = async (item: LyricsSearchResult) => {
    let lrcToSave = item.synced_lyrics || "";
    let source: "lrclib" | "manual" = "lrclib";

    if (!lrcToSave && item.plain_lyrics) {
      const rawLines = item.plain_lyrics
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (rawLines.length === 0) {
        setMsg("该条结果歌词内容为空。");
        return;
      }
      const startSec = 10;
      const usableDur = Math.max(30, (song.duration || 210) - 18);
      const step = usableDur / rawLines.length;
      lrcToSave = rawLines
        .map((text, idx) => {
          const t = startSec + idx * step;
          const m = Math.floor(t / 60);
          const s = (t - m * 60).toFixed(2).padStart(5, "0");
          return `[${String(m).padStart(2, "0")}:${s}]${text}`;
        })
        .join("\n");
      source = "manual";
    }

    if (!lrcToSave) {
      setMsg("该条结果没有可用的歌词内容。");
      return;
    }

    setSaving(true);
    try {
      const updated = await api.updateLyrics(song.id, {
        lrc_text: lrcToSave,
        source,
      });
      onSongUpdated(updated);
      onClose();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveManual = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const updated = await api.updateLyrics(song.id, {
        lrc_text: lrcText,
        source: "manual",
      });
      onSongUpdated(updated);
      onClose();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleRunWhisper = async () => {
    setWhisperStarting(true);
    setMsg(null);
    try {
      const job = await api.triggerWhisperLyrics(song.id);
      onJobStarted(job);
      onClose();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "启动听写失败");
    } finally {
      setWhisperStarting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-white/10 bg-[#121622] shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <h2 className="text-base font-semibold text-white">歌词 · {song.title}</h2>
            <p className="text-xs text-zinc-400 mt-0.5">在线匹配、语音听写或手动编辑</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 pt-4 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex gap-1.5 p-1 rounded-xl bg-black/40 border border-white/5">
            <button
              onClick={() => setTab("search")}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition ${
                tab === "search" ? "bg-white/15 text-white" : "text-zinc-400 hover:text-white"
              }`}
            >
              在线搜歌词
            </button>
            <button
              onClick={() => setTab("edit")}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg transition ${
                tab === "edit" ? "bg-white/15 text-white" : "text-zinc-400 hover:text-white"
              }`}
            >
              手动编辑
            </button>
          </div>

          <button
            onClick={handleRunWhisper}
            disabled={whisperStarting}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-teal-500/15 text-teal-300 border border-teal-500/30 hover:bg-teal-500/25 transition disabled:opacity-50"
          >
            {whisperStarting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Mic className="w-3.5 h-3.5" />
            )}
            语音听写逐字歌词
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-4">
          {tab === "search" ? (
            <>
              <form onSubmit={handleSearch} className="flex gap-2">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="歌名..."
                  className="flex-1 rounded-xl bg-black/40 border border-white/10 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-teal-400/60"
                />
                <input
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                  placeholder="歌手（可选）"
                  className="w-36 rounded-xl bg-black/40 border border-white/10 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-teal-400/60"
                />
                <button
                  type="submit"
                  disabled={searching}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold bg-teal-500 hover:bg-teal-400 text-slate-950 transition disabled:opacity-50"
                >
                  {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  搜索
                </button>
              </form>

              <div className="space-y-2">
                {results.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-white/[0.03] border border-white/10 hover:border-white/20 transition"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-white truncate">
                          {item.track_name}
                        </span>
                        {item.synced_lyrics ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-teal-500/20 text-teal-300 border border-teal-500/30">
                            同步
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-700/50 text-zinc-400">
                            纯文本
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-400 truncate mt-0.5">
                        {item.artist_name} · {item.album_name || "单曲"} · {formatTime(item.duration)}
                      </p>
                    </div>
                    <button
                      disabled={(!item.synced_lyrics && !item.plain_lyrics) || saving}
                      onClick={() => applySearchResult(item)}
                      className="shrink-0 flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/10 hover:bg-teal-500 text-white hover:text-slate-950 disabled:opacity-35 transition"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {item.synced_lyrics ? "使用" : "使用纯文本"}
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-zinc-400">
                支持粘贴带时间标签的歌词文本（如 <code className="text-teal-300">[00:12.50] 歌词内容</code>）：
              </p>
              <textarea
                value={lrcText}
                onChange={(e) => setLrcText(e.target.value)}
                rows={12}
                placeholder={`[00:12.50]故事的小黄花\n[00:16.20]从出生那年就飘着`}
                className="w-full rounded-xl bg-black/50 border border-white/10 p-3.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-teal-400/60"
              />
              <div className="flex justify-end">
                <button
                  onClick={handleSaveManual}
                  disabled={saving}
                  className="px-5 py-2 rounded-xl text-sm font-semibold bg-teal-500 hover:bg-teal-400 text-slate-950 transition disabled:opacity-50"
                >
                  {saving ? "保存中..." : "保存歌词"}
                </button>
              </div>
            </div>
          )}

          {msg && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-2.5 text-xs text-amber-200">
              {msg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
