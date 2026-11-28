import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Disc3,
  Film,
  Loader2,
  Mic,
  Music2,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "./api/client";
import { ImportSongModal } from "./components/ImportSongModal";
import { KaraokeStage } from "./components/KaraokeStage";
import { MixStudio } from "./components/MixStudio";
import { MvSearchPanel } from "./components/MvSearchPanel";
import { RecordingsPanel } from "./components/RecordingsPanel";
import type {
  CapturedTake,
  JobStatus,
  RecordingMetadata,
  SongMetadata,
  SongSummary,
} from "./types";
import { formatTime, LYRICS_SOURCE_LABELS } from "./utils/format";

type ViewMode = "library" | "recordings" | "sing" | "mix";

const STAGE_LABELS: Record<JobStatus["stage"], string> = {
  queued: "准备中",
  downloading: "获取歌曲",
  converting: "处理音频",
  separating: "提取伴奏",
  lyrics: "匹配歌词",
  encoding: "即将完成",
  done: "已完成",
  error: "制作失败",
};

const BrandMark: React.FC = () => (
  <div className="w-8 h-8 rounded-xl bg-teal-500/15 border border-teal-400/35 flex items-center justify-center">
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.5" y="6.5" width="2.4" height="5" rx="1.2" fill="#2dd4bf" opacity="0.6" />
      <rect x="7.8" y="3" width="2.4" height="12" rx="1.2" fill="#2dd4bf" />
      <rect x="13.1" y="5.5" width="2.4" height="7" rx="1.2" fill="#2dd4bf" opacity="0.8" />
    </svg>
  </div>
);

export function App() {
  const [view, setView] = useState<ViewMode>("library");
  const [songs, setSongs] = useState<SongSummary[]>([]);
  const [recordings, setRecordings] = useState<RecordingMetadata[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loadingInit, setLoadingInit] = useState(true);

  const [activeSong, setActiveSong] = useState<SongMetadata | null>(null);
  const [capturedTake, setCapturedTake] = useState<CapturedTake | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [jobs, setJobs] = useState<JobStatus[]>([]);
  const [creatingDemo, setCreatingDemo] = useState(false);

  const refreshData = useCallback(async () => {
    try {
      const [s, r] = await Promise.all([api.listSongs(), api.listRecordings()]);
      setSongs(s);
      setRecordings(r);
    } catch {
      // Backend might still be starting
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  useEffect(() => {
    const activeIds = jobs
      .filter((j) => j.stage !== "done" && j.stage !== "error")
      .map((j) => j.id);
    if (activeIds.length === 0) return;

    const timer = window.setInterval(async () => {
      let anyFinished = false;
      const updates: Record<string, JobStatus> = {};
      await Promise.all(
        activeIds.map(async (id) => {
          try {
            const fresh = await api.getJob(id);
            updates[id] = fresh;
            if (fresh.stage === "done") {
              anyFinished = true;
            }
          } catch {
            // ignore transient network errors
          }
        })
      );

      setJobs((prev) => prev.map((j) => updates[j.id] ?? j));

      if (anyFinished) {
        await refreshData();
        setActiveSong((cur) => {
          if (!cur) return cur;
          const matched = Object.values(updates).find(
            (u) => u.stage === "done" && u.song_id === cur.id
          );
          if (matched) {
            api.getSong(cur.id).then(setActiveSong).catch(() => {});
          }
          return cur;
        });
      }
    }, 1200);

    return () => window.clearInterval(timer);
  }, [jobs, refreshData]);

  const handleOpenSong = async (songId: string) => {
    try {
      const meta = await api.getSong(songId);
      setActiveSong(meta);
      setView("sing");
    } catch (err) {
      alert(err instanceof Error ? err.message : "加载歌曲失败");
    }
  };

  const handleDeleteSong = async (songId: string, title: string) => {
    if (!window.confirm(`确定移除「${title}」吗？`)) return;
    await api.deleteSong(songId);
    if (activeSong?.id === songId) {
      setActiveSong(null);
      setView("library");
    }
    await refreshData();
  };

  const handleDeleteRecording = async (recId: string) => {
    if (!window.confirm("确定删除这首作品吗？")) return;
    await api.deleteRecording(recId);
    await refreshData();
  };

  const handleCreateDemo = async () => {
    setCreatingDemo(true);
    try {
      const demo = await api.createDemoSong();
      await refreshData();
      setActiveSong(demo);
      setView("sing");
    } catch (err) {
      alert(err instanceof Error ? err.message : "创建示范曲失败");
    } finally {
      setCreatingDemo(false);
    }
  };

  const handleJobStarted = (job: JobStatus) => {
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
  };

  const dismissJob = (jobId: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
  };

  const filteredSongs = songs.filter((s) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q);
  });

  return (
    <div className="min-h-screen bg-[#0b0e14] text-zinc-100 flex flex-col">
      {/* Dark Focused Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/8 bg-[#0b0e14]/88 backdrop-blur-xl">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <button
              onClick={() => setView("library")}
              className="flex items-center gap-2.5 group cursor-pointer"
            >
              <BrandMark />
              <div className="text-left">
                <div className="text-base font-semibold tracking-wide text-white leading-none">
                  声声
                </div>
                <div className="text-[11px] text-zinc-400 mt-1">私人练歌房</div>
              </div>
            </button>

            <nav className="hidden sm:flex items-center gap-1 p-1 rounded-xl bg-white/[0.04] border border-white/8">
              <button
                onClick={() => setView("library")}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                  view === "library" || view === "sing"
                    ? "bg-white/12 text-white"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                <Music2 className="w-3.5 h-3.5" />
                曲库 ({songs.length})
              </button>
              <button
                onClick={() => setView("recordings")}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                  view === "recordings" || view === "mix"
                    ? "bg-white/12 text-white"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                <Disc3 className="w-3.5 h-3.5" />
                作品 ({recordings.length})
              </button>
            </nav>
          </div>

          <button
            onClick={() => setImportOpen(true)}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-500 hover:bg-teal-400 text-xs font-semibold text-slate-950 shadow-sm shadow-teal-500/20 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            导入
          </button>
        </div>
      </header>

      {/* Active Background Jobs Banner */}
      {jobs.length > 0 && (
        <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 pt-4 space-y-2">
          {jobs.map((job) => {
            const isDone = job.stage === "done";
            const isError = job.stage === "error";
            return (
              <div
                key={job.id}
                className={`rounded-2xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  isError
                    ? "bg-red-500/10 border-red-500/30"
                    : isDone
                    ? "bg-teal-500/10 border-teal-400/35"
                    : "bg-[#121623] border-white/10"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  {isDone ? (
                    <CheckCircle2 className="w-5 h-5 text-teal-400 shrink-0" />
                  ) : isError ? (
                    <X className="w-5 h-5 text-red-400 shrink-0" />
                  ) : (
                    <Loader2 className="w-5 h-5 text-teal-400 animate-spin shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-white/10 text-zinc-200">
                        {STAGE_LABELS[job.stage]}
                      </span>
                      <span className="text-sm font-medium text-white truncate">
                        {job.title || "新歌曲"}
                      </span>
                      {!isDone && !isError && (
                        <span className="text-xs font-mono text-teal-300 ml-auto">
                          {job.progress}%
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400 mt-1 truncate">
                      {isError ? job.error || job.message : job.message}
                    </p>
                    {!isDone && !isError && (
                      <div className="mt-2 h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-teal-400 transition-all duration-500"
                          style={{ width: `${Math.max(4, job.progress)}%` }}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                  {isDone && job.song_id && (
                    <button
                      onClick={() => {
                        dismissJob(job.id);
                        void handleOpenSong(job.song_id!);
                      }}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-xs font-semibold text-slate-950 transition cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      开唱
                    </button>
                  )}
                  {(isDone || isError) && (
                    <button
                      onClick={() => dismissJob(job.id)}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6">
        {view === "sing" && activeSong ? (
          <KaraokeStage
            song={activeSong}
            onBack={() => setView("library")}
            onSongUpdated={(updated) => {
              setActiveSong(updated);
              void refreshData();
            }}
            onJobStarted={handleJobStarted}
            onFinishTake={(take) => {
              setCapturedTake(take);
              setView("mix");
            }}
          />
        ) : view === "mix" && capturedTake ? (
          <MixStudio
            take={capturedTake}
            onBackToSing={() => setView("sing")}
            onExported={() => {
              void refreshData();
            }}
          />
        ) : view === "recordings" ? (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-xl font-semibold text-white">我的作品</h1>
                <p className="text-xs text-zinc-400 mt-1">已保存的翻唱作品，随时回听或下载</p>
              </div>
              <button
                onClick={() => setView("library")}
                className="px-3.5 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-xs text-zinc-200 transition cursor-pointer"
              >
                返回曲库
              </button>
            </div>
            <RecordingsPanel recordings={recordings} onDelete={handleDeleteRecording} />
          </div>
        ) : (
          /* Home Library & Search */
          <div className="space-y-7">
            <section className="relative rounded-3xl border border-white/10 bg-gradient-to-br from-[#141a2b] via-[#111521] to-[#101822] p-5 sm:p-7 space-y-5">
              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-3xl">
                <div className="absolute -right-12 -top-12 w-64 h-64 rounded-full bg-teal-500/12 blur-3xl" />
              </div>
              <div className="relative z-10 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                  <h1 className="text-xl sm:text-2xl font-semibold text-white tracking-tight">
                    今天想唱哪首歌？
                  </h1>
                  <p className="text-xs sm:text-sm text-zinc-400 mt-1">
                    搜一首歌名，自动提取纯净伴奏与同步歌词，戴上耳机即可录唱
                  </p>
                </div>

                {songs.length === 0 && (
                  <button
                    onClick={handleCreateDemo}
                    disabled={creatingDemo}
                    className="self-start sm:self-auto px-3.5 py-1.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/10 text-xs text-zinc-200 transition disabled:opacity-50"
                  >
                    {creatingDemo ? "准备中..." : "试唱示范曲"}
                  </button>
                )}
              </div>

              <div className="relative z-10">
                <MvSearchPanel onJobStarted={handleJobStarted} />
              </div>
            </section>

            {/* Mobile Nav */}
            <div className="flex sm:hidden gap-2">
              <button
                onClick={() => setView("library")}
                className="flex-1 py-2 rounded-xl bg-white/12 text-xs font-medium text-white"
              >
                曲库 ({songs.length})
              </button>
              <button
                onClick={() => setView("recordings")}
                className="flex-1 py-2 rounded-xl bg-white/5 text-xs font-medium text-zinc-400"
              >
                作品 ({recordings.length})
              </button>
            </div>

            {/* Song Library Grid */}
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-zinc-100">我的曲库</h2>
                {songs.length > 0 && (
                  <div className="relative w-full sm:w-60">
                    <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="筛选曲库..."
                      className="w-full rounded-xl bg-white/[0.04] border border-white/10 pl-9 pr-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-teal-400/60"
                    />
                  </div>
                )}
              </div>

              {loadingInit ? (
                <div className="py-16 flex items-center justify-center gap-2 text-zinc-400 text-sm">
                  <Loader2 className="w-4 h-4 animate-spin text-teal-400" />
                  正在载入曲库...
                </div>
              ) : filteredSongs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-14 text-center space-y-2">
                  <Music2 className="w-8 h-8 mx-auto text-zinc-600" />
                  <p className="text-sm font-medium text-zinc-300">
                    {songs.length === 0 ? "曲库还是空的" : "没有找到这首歌"}
                  </p>
                  <p className="text-xs text-zinc-500">
                    在上方搜一首喜欢的歌，或点击右上角「导入」添加
                  </p>
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredSongs.map((song) => {
                    const badge = LYRICS_SOURCE_LABELS[song.lyrics_source];
                    return (
                      <div
                        key={song.id}
                        className="group rounded-2xl border border-white/10 bg-[#121623] hover:border-teal-400/40 p-4 flex flex-col justify-between gap-4 transition"
                      >
                        <div className="flex items-start gap-3.5">
                          <div className="w-14 h-14 rounded-xl overflow-hidden shrink-0 bg-teal-500/15 border border-white/10 flex items-center justify-center">
                            {song.has_cover ? (
                              <img
                                src={api.songAudioUrl(song.id, "cover")}
                                alt={song.title}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Music2 className="w-5 h-5 text-teal-300" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <h3 className="text-sm font-semibold text-white truncate">
                              {song.title}
                            </h3>
                            <p className="text-xs text-zinc-400 truncate mt-0.5">
                              {song.artist}
                            </p>
                            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                              <span className="text-[11px] font-mono text-zinc-400">
                                {formatTime(song.duration)}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 text-[10px] rounded-md border ${badge.color}`}
                              >
                                {badge.label}
                              </span>
                              {song.has_video && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] rounded-md border bg-white/[0.06] text-zinc-300 border-white/10">
                                  <Film className="w-2.5 h-2.5" />
                                  MV
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleOpenSong(song.id)}
                            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-white/10 group-hover:bg-teal-500 text-xs font-semibold text-white group-hover:text-slate-950 transition cursor-pointer"
                          >
                            <Mic className="w-3.5 h-3.5" />
                            开唱
                          </button>
                          <button
                            onClick={() => handleDeleteSong(song.id, song.title)}
                            className="p-2 rounded-xl bg-white/5 hover:bg-red-500/20 text-zinc-500 hover:text-red-300 transition cursor-pointer"
                            title="移除歌曲"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <ImportSongModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onJobStarted={handleJobStarted}
      />
    </div>
  );
}

export default App;
