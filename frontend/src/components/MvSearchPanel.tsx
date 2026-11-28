import React, { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Film, Loader2, Music2, Search, X } from "lucide-react";
import { api } from "../api/client";
import type { JobStatus, MvSearchCandidate, SongSuggestion } from "../types";
import { formatTime } from "../utils/format";

interface Props {
  onJobStarted: (job: JobStatus) => void;
}

const QUICK_PICKS = ["周杰伦 晴天", "陈奕迅 十年", "王力宏 花田错", "林俊杰 江南", "邓紫棋 泡沫"];

function formatViews(views: number): string {
  if (!views || views <= 0) return "";
  if (views >= 100_000_000) return `${(views / 100_000_000).toFixed(1)}亿播放`;
  if (views >= 10_000) return `${Math.round(views / 10_000)}万播放`;
  return `${views}次播放`;
}

export const MvSearchPanel: React.FC<Props> = ({ onJobStarted }) => {
  const [query, setQuery] = useState("");
  const [keepMv, setKeepMv] = useState(true);
  const [lyricsMode, setLyricsMode] = useState<"auto" | "whisper" | "lrclib">("auto");

  const [suggestions, setSuggestions] = useState<SongSuggestion[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const suppressSuggestRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const [searching, setSearching] = useState(false);
  const [bestResult, setBestResult] = useState<MvSearchCandidate | null>(null);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || suppressSuggestRef.current) {
      suppressSuggestRef.current = false;
      setSuggestions([]);
      setDropdownOpen(false);
      setHighlightIdx(-1);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const list = await api.suggestSongs(trimmed, 6);
        if (cancelled) return;
        setSuggestions(list);
        setDropdownOpen(list.length > 0);
        setHighlightIdx(-1);
      } catch {
        if (!cancelled) {
          setSuggestions([]);
          setDropdownOpen(false);
        }
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const runSearch = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    suppressSuggestRef.current = true;
    setQuery(trimmed);
    setDropdownOpen(false);
    setSuggestions([]);
    setHighlightIdx(-1);
    setSearching(true);
    setError(null);
    setBestResult(null);
    setSearchedQuery(trimmed);
    try {
      const list = await api.searchMv(trimmed, 1);
      if (list.length === 0) {
        setError("暂无匹配音源，请核对歌名或点击右上角「导入」添加。");
      } else {
        setBestResult(list[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "搜索失败，请稍后重试");
    } finally {
      setSearching(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dropdownOpen && highlightIdx >= 0 && highlightIdx < suggestions.length) {
      void runSearch(suggestions[highlightIdx].query);
      return;
    }
    void runSearch(query);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === "Escape") {
      setDropdownOpen(false);
    }
  };

  const handlePickCandidate = async (item: MvSearchCandidate) => {
    setPicking(true);
    setError(null);
    try {
      const job = await api.importUrl({
        url: item.url,
        lyrics_mode: lyricsMode,
        keep_mv: keepMv,
      });
      onJobStarted(job);
      setBestResult(null);
      setSearchedQuery("");
      setQuery("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "添加失败，请重试");
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
        <div ref={containerRef} className="relative flex-1">
          <Search className="w-4 h-4 text-zinc-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => {
              if (suggestions.length > 0) setDropdownOpen(true);
            }}
            onKeyDown={handleKeyDown}
            placeholder="搜歌名或歌手，如：周杰伦 晴天..."
            className="w-full rounded-xl bg-black/45 border border-white/12 pl-11 pr-10 py-3.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-teal-400/70 focus:ring-2 focus:ring-teal-400/20 transition"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setBestResult(null);
                setSearchedQuery("");
                setSuggestions([]);
                setDropdownOpen(false);
                setError(null);
              }}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-zinc-200 transition"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          {/* Autocomplete Dropdown */}
          {dropdownOpen && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 rounded-xl border border-white/12 bg-[#141926]/98 backdrop-blur-xl shadow-2xl overflow-hidden py-1">
              {suggestions.map((sug, idx) => {
                const active = idx === highlightIdx;
                return (
                  <button
                    key={`${sug.query}-${idx}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      void runSearch(sug.query);
                    }}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    className={`w-full px-4 py-2.5 flex items-center gap-2.5 text-left transition ${
                      active ? "bg-teal-500/20 text-white" : "text-zinc-200 hover:bg-white/8"
                    }`}
                  >
                    <Music2 className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                    <span className="text-sm font-medium truncate">{sug.title}</span>
                    {sug.artist && (
                      <span className="text-xs text-zinc-400 truncate">{sug.artist}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={searching || !query.trim()}
          className="flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-sm font-semibold text-slate-950 shadow-lg shadow-teal-500/20 disabled:opacity-45 transition shrink-0 cursor-pointer"
        >
          {searching ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              查找中
            </>
          ) : (
            <span>搜索</span>
          )}
        </button>
      </form>

      {/* Subtle Options & Quick Picks */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-zinc-200 cursor-pointer select-none transition">
            <input
              type="checkbox"
              checked={keepMv}
              onChange={(e) => setKeepMv(e.target.checked)}
              className="rounded border-white/20 bg-black/40 accent-teal-500 w-3.5 h-3.5"
            />
            <Film className="w-3.5 h-3.5 text-teal-400" />
            <span>保留 MV 画面</span>
          </label>

          <select
            value={lyricsMode}
            onChange={(e) => setLyricsMode(e.target.value as "auto" | "whisper" | "lrclib")}
            className="rounded-lg bg-black/35 border border-white/10 px-2.5 py-1 text-xs text-zinc-300 focus:outline-none focus:border-teal-400/60 transition"
          >
            <option value="auto" className="bg-[#141926]">歌词：自动匹配</option>
            <option value="whisper" className="bg-[#141926]">歌词：语音听写（逐字）</option>
            <option value="lrclib" className="bg-[#141926]">歌词：仅在线搜索</option>
          </select>
        </div>

        {!bestResult && !searching && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-zinc-500">试试：</span>
            {QUICK_PICKS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => void runSearch(item)}
                className="px-2.5 py-1 rounded-full bg-white/[0.05] hover:bg-teal-500/20 border border-white/10 hover:border-teal-400/40 text-zinc-300 hover:text-teal-200 transition cursor-pointer"
              >
                {item}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl bg-red-500/12 border border-red-500/25 px-4 py-2.5 text-xs text-red-200">
          {error}
        </div>
      )}

      {searching && (
        <div className="h-32 rounded-2xl border border-white/8 bg-white/[0.03] animate-pulse" />
      )}

      {/* Single Best MV Result Card */}
      {!searching && bestResult && (
        <div className="space-y-2.5 pt-1">
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
            <span>
              {bestResult.resolved_query
                ? `已自动补全为「${bestResult.resolved_query}」`
                : `为「${searchedQuery}」找到最佳版本`}
            </span>
            <button
              type="button"
              onClick={() => {
                setBestResult(null);
                setSearchedQuery("");
              }}
              className="text-zinc-500 hover:text-zinc-200 transition"
            >
              收起
            </button>
          </div>

          <div className="rounded-2xl border border-teal-400/35 bg-[#151c29] p-4 flex flex-col sm:flex-row gap-4 shadow-xl">
            <div className="relative w-full sm:w-52 aspect-video rounded-xl overflow-hidden bg-black shrink-0 border border-white/10 self-center">
              {bestResult.thumbnail && (
                <img
                  src={bestResult.thumbnail}
                  alt={bestResult.title}
                  className="w-full h-full object-cover"
                />
              )}
              <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/80 text-[11px] font-mono text-white">
                {formatTime(bestResult.duration)}
              </span>
            </div>

            <div className="min-w-0 flex-1 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-base font-semibold text-white leading-snug">
                    {bestResult.title}
                  </h3>
                  <a
                    href={bestResult.url}
                    target="_blank"
                    rel="noreferrer"
                    title="预览原视频"
                    className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 shrink-0 transition"
                  >
                    <ArrowUpRight className="w-4 h-4" />
                  </a>
                </div>

                <p className="text-xs text-zinc-400 mt-1">
                  {bestResult.channel}
                  {bestResult.view_count > 0 ? ` · ${formatViews(bestResult.view_count)}` : ""}
                </p>

                <div className="flex items-center gap-1.5 flex-wrap mt-2.5">
                  {bestResult.badges.map((b) => (
                    <span
                      key={b}
                      className="px-2 py-0.5 rounded-md text-[11px] bg-teal-500/15 text-teal-300 border border-teal-500/30"
                    >
                      {b}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={picking}
                  onClick={() => void handlePickCandidate(bestResult)}
                  className="w-full sm:w-auto flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-sm font-semibold text-slate-950 shadow-lg shadow-teal-500/20 transition disabled:opacity-45 cursor-pointer"
                >
                  {picking ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      准备中...
                    </>
                  ) : (
                    <span>制作伴奏并开唱</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
