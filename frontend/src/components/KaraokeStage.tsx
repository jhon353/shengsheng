import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Edit3,
  Film,
  Headphones,
  Loader2,
  Mic,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Volume2,
  Wand2,
} from "lucide-react";
import { api } from "../api/client";
import { KtvPlaybackEngine } from "../audio/ktvEngine";
import { MicRecorder } from "../audio/micRecorder";
import type { CapturedTake, JobStatus, LyricLine, SongMetadata } from "../types";
import { formatTime } from "../utils/format";
import { LyricsEditorModal } from "./LyricsEditorModal";

interface Props {
  song: SongMetadata;
  onBack: () => void;
  onSongUpdated: (song: SongMetadata) => void;
  onJobStarted: (job: JobStatus) => void;
  onFinishTake: (take: CapturedTake) => void;
}

export const KaraokeStage: React.FC<Props> = ({
  song,
  onBack,
  onSongUpdated,
  onJobStarted,
  onFinishTake,
}) => {
  const engineRef = useRef<KtvPlaybackEngine | null>(null);
  const recorderRef = useRef<MicRecorder | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const offsetSaveTimerRef = useRef<number | null>(null);

  const [showMvBg, setShowMvBg] = useState(true);
  const [showSyncBar, setShowSyncBar] = useState(false);

  const [loadingAudio, setLoadingAudio] = useState(true);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [duration, setDuration] = useState(song.duration || 0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const [vocalLevel, setVocalLevel] = useState(0);
  const [masterVolume, setMasterVolume] = useState(0.9);

  const [lyricsOffset, setLyricsOffset] = useState<number>(song.lyrics_offset ?? 0);
  const [autoAligning, setAutoAligning] = useState(false);
  const [alignToast, setAlignToast] = useState<string | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const recordStartOffsetRef = useRef(0);

  const [lyricsModalOpen, setLyricsModalOpen] = useState(false);

  useEffect(() => {
    setLyricsOffset(song.lyrics_offset ?? 0);
  }, [song.id, song.lyrics_offset]);

  useEffect(() => {
    let cancelled = false;
    const engine = new KtvPlaybackEngine();
    engineRef.current = engine;

    setLoadingAudio(true);
    setAudioError(null);
    setCurrentTime(0);
    setIsPlaying(false);

    const accompUrl = api.songAudioUrl(song.id, "accompaniment");
    const vocalsUrl = song.has_vocals ? api.songAudioUrl(song.id, "vocals") : undefined;

    engine
      .load(accompUrl, vocalsUrl)
      .then((dur) => {
        if (cancelled) return;
        setDuration(dur);
        engine.setVocalLevel(0);
        engine.setMasterVolume(0.9);
        setLoadingAudio(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setAudioError(err instanceof Error ? err.message : "音频加载失败");
        setLoadingAudio(false);
      });

    return () => {
      cancelled = true;
      if (offsetSaveTimerRef.current !== null) {
        window.clearTimeout(offsetSaveTimerRef.current);
      }
      engine.dispose();
      engineRef.current = null;
      recorderRef.current?.dispose();
      recorderRef.current = null;
    };
  }, [song.id, song.has_vocals]);

  const finishRecordingAndGoMix = useCallback(async () => {
    const engine = engineRef.current;
    const rec = recorderRef.current;
    engine?.pause();
    setIsPlaying(false);

    if (rec && rec.isRecording()) {
      const { blob, durationSec } = await rec.stop();
      setIsRecording(false);
      setMicLevel(0);
      if (durationSec < 0.8 || blob.size < 200) {
        setMicError("未能录到有效人声，请确认麦克风权限已开启并唱满 1 秒以上。");
        return;
      }
      onFinishTake({
        song,
        vocalBlob: blob,
        startOffsetSec: recordStartOffsetRef.current,
        durationSec,
      });
    }
  }, [onFinishTake, song]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.onEnded(() => {
      if (recorderRef.current?.isRecording()) {
        finishRecordingAndGoMix();
      } else {
        setIsPlaying(false);
      }
    });
  }, [finishRecordingAndGoMix]);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const engine = engineRef.current;
      if (engine && engine.isPlaying()) {
        const t = engine.getCurrentTime();
        setCurrentTime(t);
        const vid = videoRef.current;
        if (vid && song.has_video && showMvBg) {
          if (vid.paused && vid.readyState >= 2) {
            vid.play().catch(() => {});
          }
          if (Math.abs(vid.currentTime - t) > 0.35) {
            vid.currentTime = t;
          }
        }
      } else {
        const vid = videoRef.current;
        if (vid && !vid.paused) {
          vid.pause();
        }
      }
      const rec = recorderRef.current;
      if (rec && rec.isRecording()) {
        setMicLevel(rec.getInputLevel());
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [song.has_video, showMvBg]);

  const lyricTime = currentTime - lyricsOffset;

  const firstSungIndex = useMemo(() => {
    const idx = song.lyrics.findIndex(
      (ln) => ln.text.trim().length > 0 && !ln.text.trim().startsWith("♪")
    );
    return idx >= 0 ? idx : 0;
  }, [song.lyrics]);

  const activeIndex = useMemo(() => {
    if (!song.lyrics.length) return -1;
    let idx = -1;
    for (let i = 0; i < song.lyrics.length; i++) {
      if (lyricTime >= song.lyrics[i].start) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [song.lyrics, lyricTime]);

  const prepCue = useMemo(() => {
    if (!song.lyrics.length) return null;

    const firstSung = song.lyrics[firstSungIndex];
    const firstSungStart = firstSung.start + lyricsOffset;

    if (firstSungStart > 1.2 && currentTime < firstSungStart) {
      const remaining = Math.max(0, firstSungStart - currentTime);
      return {
        kind: "intro" as const,
        remaining,
        totalLeadIn: firstSungStart,
        nextText: firstSung.text,
        urgent: remaining <= 3.5,
        beatNum: remaining <= 3.5 ? Math.max(1, Math.min(3, Math.ceil(remaining))) : null,
      };
    }

    const nextIdx = activeIndex + 1;
    if (nextIdx > firstSungIndex && nextIdx < song.lyrics.length) {
      const prevLine = song.lyrics[activeIndex];
      const nextLine = song.lyrics[nextIdx];
      const gapFromPrevStart = prevLine ? nextLine.start - prevLine.start : 0;
      const nextStartAudio = nextLine.start + lyricsOffset;
      const remaining = nextStartAudio - currentTime;

      if (gapFromPrevStart >= 6.5 && remaining > 0 && remaining <= 3.5) {
        return {
          kind: "interlude" as const,
          remaining,
          totalLeadIn: 3.5,
          nextText: nextLine.text,
          urgent: true,
          beatNum: Math.max(1, Math.min(3, Math.ceil(remaining))),
        };
      }
    }

    return null;
  }, [song.lyrics, firstSungIndex, lyricsOffset, currentTime, activeIndex]);

  useEffect(() => {
    const targetIdx = activeIndex >= 0 ? activeIndex : firstSungIndex;
    if (targetIdx < 0 || !song.lyrics.length) return;
    const el = lineRefs.current[targetIdx];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeIndex, firstSungIndex, song.lyrics.length]);

  const updateOffset = (nextVal: number) => {
    const rounded = Math.round(Math.max(-30, Math.min(90, nextVal)) * 100) / 100;
    setLyricsOffset(rounded);
    if (offsetSaveTimerRef.current !== null) {
      window.clearTimeout(offsetSaveTimerRef.current);
    }
    offsetSaveTimerRef.current = window.setTimeout(() => {
      api
        .updateLyricsOffset(song.id, rounded)
        .then((updated) => onSongUpdated(updated))
        .catch(() => {});
    }, 350);
  };

  const handleAutoAlign = async () => {
    setAutoAligning(true);
    setAlignToast(null);
    try {
      const updated = await api.autoAlignLyrics(song.id);
      const val = updated.lyrics_offset ?? 0;
      setLyricsOffset(val);
      onSongUpdated(updated);
      setAlignToast(`歌词已重新对拍 (${val >= 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}s)`);
      window.setTimeout(() => setAlignToast(null), 3500);
    } catch (err) {
      setAlignToast(err instanceof Error ? err.message : "自动对拍失败");
      window.setTimeout(() => setAlignToast(null), 3500);
    } finally {
      setAutoAligning(false);
    }
  };

  const handleTogglePlay = async () => {
    if (loadingAudio || countdown !== null) return;
    const engine = engineRef.current;
    if (!engine) return;

    // Synchronously unlock iOS Safari AudioContext inside user tap
    engine.unlock("playback");

    if (isRecording) {
      await finishRecordingAndGoMix();
      return;
    }

    if (engine.isPlaying()) {
      engine.pause();
      setIsPlaying(false);
    } else {
      await engine.play();
      setIsPlaying(true);
    }
  };

  const handleSeek = async (sec: number) => {
    if (isRecording || countdown !== null) return;
    const engine = engineRef.current;
    if (!engine) return;
    const clamped = Math.max(0, Math.min(duration, sec));
    await engine.seek(clamped);
    setCurrentTime(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const handleRestart = async () => {
    if (countdown !== null) return;
    if (isRecording && recorderRef.current?.isRecording()) {
      await recorderRef.current.stop();
      setIsRecording(false);
    }
    const engine = engineRef.current;
    if (!engine) return;
    engine.stop();
    setCurrentTime(0);
    setIsPlaying(false);
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  };

  const handleStartRecording = async () => {
    if (loadingAudio || countdown !== null || isRecording) return;
    setMicError(null);

    const engine = engineRef.current;
    if (!engine) return;

    // MUST unlock synchronously inside tap before any await (critical for iOS Safari!)
    engine.unlock("play-and-record");

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setMicError("手机/局域网录唱需要使用 https:// 访问（当前 HTTP 连接会被浏览器禁用麦克风）。");
      return;
    }

    try {
      if (!recorderRef.current) {
        recorderRef.current = new MicRecorder();
      }
      await recorderRef.current.prepare(engine.getContext());
    } catch {
      setMicError("未能开启麦克风，请在浏览器地址栏允许麦克风权限后再试。");
      return;
    }

    engine.pause();
    setIsPlaying(false);

    const startFrom = currentTime >= Math.max(0, duration - 2) ? 0 : currentTime;
    setCurrentTime(startFrom);

    for (const num of [3, 2, 1]) {
      setCountdown(num);
      await new Promise((r) => setTimeout(r, 700));
    }
    setCountdown(null);

    recordStartOffsetRef.current = startFrom;
    await recorderRef.current.start(engine.getContext());
    setIsRecording(true);
    await engine.play(startFrom);
    setIsPlaying(true);
  };

  const handleCancelRecording = () => {
    engineRef.current?.pause();
    setIsPlaying(false);
    if (recorderRef.current?.isRecording()) {
      void recorderRef.current.stop();
    }
    setIsRecording(false);
    setMicLevel(0);
  };

  const handleVocalSlider = (val: number) => {
    setVocalLevel(val);
    engineRef.current?.setVocalLevel(val);
  };

  const handleMasterSlider = (val: number) => {
    setMasterVolume(val);
    engineRef.current?.setMasterVolume(val);
  };

  const renderLyricLineContent = (line: LyricLine, isActive: boolean) => {
    if (line.words && line.words.length > 0 && isActive) {
      return (
        <span className="inline-flex flex-wrap justify-center gap-x-[0.06em]">
          {line.words.map((w, wi) => {
            const span = Math.max(0.05, w.end - w.start);
            const pct = Math.max(0, Math.min(100, ((lyricTime - w.start) / span) * 100));
            return (
              <span
                key={`${wi}-${w.start}`}
                style={{
                  backgroundImage: `linear-gradient(90deg, #2dd4bf 0%, #5eead4 ${pct}%, rgba(255,255,255,0.42) ${pct}%)`,
                  WebkitBackgroundClip: "text",
                  WebkitTextFillColor: "transparent",
                }}
              >
                {w.word}
              </span>
            );
          })}
        </span>
      );
    }
    return <span>{line.text}</span>;
  };

  return (
    <div className="flex flex-col h-[calc(100vh-4.5rem)] max-h-[860px] rounded-3xl border border-white/10 bg-gradient-to-b from-[#131826] via-[#0f131d] to-[#0b0e14] overflow-hidden relative shadow-2xl">
      {/* Top Stage Header */}
      <div className="relative z-10 flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-white/10 bg-black/25 backdrop-blur-md">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => {
              if (isRecording) handleCancelRecording();
              onBack();
            }}
            className="p-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white transition cursor-pointer"
            title="返回曲库"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-white truncate">{song.title}</h2>
            <p className="text-xs text-zinc-400 truncate">{song.artist}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.05] border border-white/10 text-zinc-300 text-xs">
            <Headphones className="w-3.5 h-3.5 text-teal-400" />
            <span>戴耳机录唱效果更好</span>
          </div>
          {song.has_video && (
            <button
              onClick={() => setShowMvBg((v) => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                showMvBg
                  ? "bg-teal-500/15 border-teal-400/40 text-teal-200"
                  : "bg-white/[0.06] border-white/10 text-zinc-400 hover:text-white"
              }`}
            >
              <Film className="w-3.5 h-3.5" />
              MV
            </button>
          )}
          <button
            onClick={() => setLyricsModalOpen(true)}
            disabled={isRecording}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-medium text-zinc-200 disabled:opacity-40 transition cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
            歌词
          </button>
        </div>
      </div>

      {/* Main Stage Body: Responsive Original-Aspect MV + Dark Focused Lyrics */}
      <div
        className={`relative flex-1 min-h-0 flex overflow-hidden ${
          song.has_video && showMvBg ? "flex-col lg:flex-row" : "flex-col"
        }`}
      >
        {song.has_video && showMvBg && (
          <div className="shrink-0 w-full lg:w-[52%] lg:h-full bg-black/90 border-b lg:border-b-0 lg:border-r border-white/10 flex items-center justify-center p-2.5 sm:p-4">
            <div className="w-full aspect-video max-h-[36vh] lg:max-h-full rounded-xl overflow-hidden bg-black flex items-center justify-center ring-1 ring-white/10">
              <video
                ref={videoRef}
                src={api.songAudioUrl(song.id, "video")}
                muted
                playsInline
                preload="auto"
                className="w-full h-full object-contain"
              />
            </div>
          </div>
        )}

        {/* Dark Focused Lyrics Viewport */}
        <div className="relative flex-1 min-h-0 overflow-hidden">
          {!loadingAudio && !audioError && prepCue && (
            <div className="pointer-events-none absolute top-3.5 left-1/2 -translate-x-1/2 z-20 w-[min(92%,420px)]">
              <div
                className={`rounded-2xl border backdrop-blur-xl px-4 py-2.5 text-center transition-all duration-300 shadow-2xl ${
                  prepCue.urgent
                    ? "bg-teal-950/90 border-teal-400/50"
                    : "bg-[#151b2a]/90 border-white/12"
                }`}
              >
                {prepCue.urgent ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-center gap-3">
                      <div className="flex items-center gap-1.5">
                        {[3, 2, 1].map((dot) => {
                          const lit = (prepCue.beatNum ?? 0) >= dot;
                          return (
                            <span
                              key={dot}
                              className={`w-2.5 h-2.5 rounded-full transition-all duration-200 ${
                                lit
                                  ? "bg-teal-400 shadow-[0_0_10px_rgba(45,212,191,0.85)] scale-110"
                                  : "bg-white/20 scale-90"
                              }`}
                            />
                          );
                        })}
                      </div>
                      <span className="text-lg font-bold text-teal-300 font-mono tabular-nums">
                        {prepCue.beatNum}
                      </span>
                      <span className="text-xs font-medium text-white">
                        {prepCue.kind === "intro" ? "准备进唱" : "准备接唱"}
                      </span>
                    </div>
                    <p className="text-xs text-teal-100/85 truncate">{prepCue.nextText}</p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-400">
                        {isPlaying ? "前奏中" : "点击下方试唱或录唱"}
                      </span>
                      <span className="font-mono text-zinc-200">
                        <strong className="text-teal-300">{Math.ceil(prepCue.remaining)}</strong> 秒后进唱
                      </span>
                    </div>
                    <div className="h-1 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-teal-400 transition-all duration-100"
                        style={{
                          width: `${Math.max(
                            2,
                            Math.min(
                              100,
                              ((prepCue.totalLeadIn - prepCue.remaining) /
                                Math.max(0.1, prepCue.totalLeadIn)) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                    <p className="text-[11px] text-zinc-500 truncate">{prepCue.nextText}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {loadingAudio ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="w-7 h-7 animate-spin text-teal-400" />
              <p className="text-sm">正在载入伴奏...</p>
            </div>
          ) : audioError ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-red-300 px-6 text-center">
              <p className="text-sm">{audioError}</p>
              <button
                onClick={onBack}
                className="px-4 py-2 rounded-xl bg-white/10 text-white text-xs"
              >
                返回曲库
              </button>
            </div>
          ) : song.lyrics.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center gap-4 text-center px-6">
              <p className="text-sm text-zinc-300">这首歌还没有歌词</p>
              <button
                onClick={() => setLyricsModalOpen(true)}
                className="px-5 py-2 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-semibold transition cursor-pointer"
              >
                去配歌词
              </button>
            </div>
          ) : (
            <div
              className={`h-full overflow-y-auto no-scrollbar px-6 text-center space-y-5 ${
                song.has_video && showMvBg ? "py-[14vh] lg:py-[22vh]" : "py-[24vh]"
              }`}
            >
              {song.lyrics.map((line, idx) => {
                const isActive = idx === activeIndex;
                const isUpcomingFirst = activeIndex < 0 && idx === firstSungIndex;
                const isPast = idx < activeIndex;
                const lineSpan = Math.max(0.2, line.end - line.start);
                const linePct = isActive
                  ? Math.max(0, Math.min(100, ((lyricTime - line.start) / lineSpan) * 100))
                  : 0;

                return (
                  <button
                    key={`${idx}-${line.start}`}
                    ref={(el) => {
                      lineRefs.current[idx] = el;
                    }}
                    type="button"
                    onClick={() => handleSeek(line.start + lyricsOffset)}
                    disabled={isRecording}
                    className={`block w-full max-w-3xl mx-auto transition-all duration-300 cursor-pointer disabled:cursor-default ${
                      isActive
                        ? "text-2xl sm:text-3xl font-bold text-white scale-[1.03] drop-shadow-[0_0_20px_rgba(45,212,191,0.3)]"
                        : isUpcomingFirst
                        ? "text-lg sm:text-xl font-medium text-teal-100/90"
                        : isPast
                        ? "text-base sm:text-lg text-zinc-600 hover:text-zinc-400"
                        : "text-base sm:text-lg text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {renderLyricLineContent(line, isActive)}
                    {isActive && (!line.words || line.words.length === 0) && (
                      <div className="mt-2.5 mx-auto w-28 h-[3px] rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-teal-400 transition-all duration-75"
                          style={{ width: `${linePct}%` }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-[#111521] to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#0c1018] to-transparent" />
        </div>

        {/* 3-2-1 Recording Countdown */}
        {countdown !== null && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/75 backdrop-blur-sm">
            <div className="text-7xl font-bold text-teal-400 font-mono">{countdown}</div>
            <p className="mt-3 text-xs text-zinc-300">准备开始录唱...</p>
          </div>
        )}
      </div>

      {/* Feedback Toasts */}
      {micError && (
        <div className="mx-5 mb-2 rounded-xl bg-red-500/15 border border-red-500/30 px-4 py-2 text-xs text-red-200 flex items-center justify-between">
          <span>{micError}</span>
          <button onClick={() => setMicError(null)} className="text-red-300 hover:text-white ml-3">
            关闭
          </button>
        </div>
      )}
      {alignToast && (
        <div className="mx-5 mb-2 rounded-xl bg-teal-500/15 border border-teal-400/30 px-4 py-2 text-xs text-teal-200 text-center">
          {alignToast}
        </div>
      )}

      {/* Bottom Studio Control Deck */}
      <div className="relative z-10 px-4 sm:px-5 py-3.5 border-t border-white/10 bg-[#0d111a]/95 backdrop-blur-xl space-y-3">
        {showSyncBar && song.lyrics.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/8 text-xs">
            <div className="flex items-center gap-2 text-zinc-400">
              <span>歌词对拍</span>
              <span className="px-2 py-0.5 rounded bg-white/8 font-mono text-teal-300">
                {lyricsOffset >= 0 ? `+${lyricsOffset.toFixed(2)}s` : `${lyricsOffset.toFixed(2)}s`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => updateOffset(lyricsOffset - 0.5)}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-zinc-300 transition"
              >
                提前 0.5s
              </button>
              <button
                type="button"
                onClick={() => updateOffset(lyricsOffset - 0.1)}
                className="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-zinc-300 transition"
              >
                -0.1s
              </button>
              <button
                type="button"
                onClick={() => updateOffset(lyricsOffset + 0.1)}
                className="px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-zinc-300 transition"
              >
                +0.1s
              </button>
              <button
                type="button"
                onClick={() => updateOffset(lyricsOffset + 0.5)}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] text-zinc-300 transition"
              >
                延后 0.5s
              </button>
              {song.has_vocals && (
                <button
                  type="button"
                  onClick={handleAutoAlign}
                  disabled={autoAligning}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/35 text-teal-200 transition disabled:opacity-50"
                >
                  {autoAligning ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Wand2 className="w-3 h-3" />
                  )}
                  自动对拍
                </button>
              )}
              {lyricsOffset !== 0 && (
                <button
                  type="button"
                  onClick={() => updateOffset(0)}
                  className="px-2 py-1 rounded-lg text-zinc-500 hover:text-zinc-200 transition"
                >
                  归零
                </button>
              )}
            </div>
          </div>
        )}

        {/* Progress Scrubber */}
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-mono text-zinc-400 w-10 text-right">
            {formatTime(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0.1, duration)}
            step={0.05}
            value={Math.min(currentTime, duration)}
            disabled={isRecording || loadingAudio}
            onChange={(e) => handleSeek(parseFloat(e.target.value))}
            className="ktv-slider flex-1 disabled:opacity-45"
          />
          <span className="text-[11px] font-mono text-zinc-400 w-10">
            {formatTime(duration)}
          </span>
        </div>

        {/* Main Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center rounded-xl bg-white/[0.06] border border-white/10 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => handleVocalSlider(0)}
                className={`px-2.5 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                  vocalLevel < 0.1
                    ? "bg-teal-500 text-slate-950"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                伴奏
              </button>
              <button
                type="button"
                onClick={() => handleVocalSlider(0.32)}
                className={`px-2.5 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                  vocalLevel >= 0.1 && vocalLevel < 0.75
                    ? "bg-teal-500 text-slate-950"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                导唱
              </button>
              <button
                type="button"
                onClick={() => handleVocalSlider(1)}
                className={`px-2.5 py-1.5 rounded-lg font-medium transition cursor-pointer ${
                  vocalLevel >= 0.75
                    ? "bg-teal-500 text-slate-950"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                原唱
              </button>
            </div>

            {song.lyrics.length > 0 && (
              <button
                type="button"
                onClick={() => setShowSyncBar((v) => !v)}
                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs border transition cursor-pointer ${
                  showSyncBar
                    ? "bg-teal-500/15 border-teal-400/40 text-teal-200"
                    : "bg-transparent border-white/10 text-zinc-400 hover:text-white"
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                对拍
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRestart}
              disabled={loadingAudio}
              title="重头开始"
              className="p-2.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] text-zinc-300 hover:text-white transition disabled:opacity-40 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            {!isRecording ? (
              <>
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  disabled={loadingAudio}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.1] hover:bg-white/[0.16] text-sm font-medium text-white transition disabled:opacity-40 cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {isPlaying ? "暂停" : "试唱"}
                </button>

                <button
                  type="button"
                  onClick={handleStartRecording}
                  disabled={loadingAudio || countdown !== null}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-sm font-semibold text-slate-950 shadow-lg shadow-teal-500/25 transition disabled:opacity-40 cursor-pointer"
                >
                  <Mic className="w-4 h-4" />
                  开始录唱
                </button>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/35">
                  <span className="w-2 h-2 rounded-full bg-red-500 animate-ping" />
                  <span className="text-xs font-medium text-red-200">录制中</span>
                  <div className="flex items-end gap-0.5 h-3.5 w-10">
                    {[0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((th, i) => (
                      <span
                        key={i}
                        className={`flex-1 rounded-sm transition-all duration-75 ${
                          micLevel >= th ? "bg-teal-400" : "bg-white/15"
                        }`}
                        style={{ height: `${35 + i * 12}%` }}
                      />
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleCancelRecording}
                  className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-zinc-300 transition cursor-pointer"
                >
                  重录
                </button>

                <button
                  type="button"
                  onClick={finishRecordingAndGoMix}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-sm font-semibold text-slate-950 shadow-lg shadow-teal-500/25 transition cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  完成并调音
                </button>
              </>
            )}
          </div>

          <div className="hidden lg:flex items-center gap-2 text-xs text-zinc-400">
            <Volume2 className="w-4 h-4" />
            <input
              type="range"
              min={0}
              max={1.2}
              step={0.02}
              value={masterVolume}
              onChange={(e) => handleMasterSlider(parseFloat(e.target.value))}
              className="ktv-slider w-20"
            />
          </div>
        </div>
      </div>

      <LyricsEditorModal
        open={lyricsModalOpen}
        song={song}
        onClose={() => setLyricsModalOpen(false)}
        onSongUpdated={onSongUpdated}
        onJobStarted={onJobStarted}
      />
    </div>
  );
};
