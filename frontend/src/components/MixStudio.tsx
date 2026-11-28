import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { api } from "../api/client";
import { MixPreviewEngine } from "../audio/mixPreviewEngine";
import type { CapturedTake, RecordingMetadata, ReverbPreset } from "../types";
import { formatTime, REVERB_PRESETS } from "../utils/format";

interface Props {
  take: CapturedTake;
  onBackToSing: () => void;
  onExported: (rec: RecordingMetadata) => void;
}

export const MixStudio: React.FC<Props> = ({ take, onBackToSing, onExported }) => {
  const engineRef = useRef<MixPreviewEngine | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [duration, setDuration] = useState(take.song.duration || 0);
  const [currentTime, setCurrentTime] = useState(take.startOffsetSec);
  const [isPlaying, setIsPlaying] = useState(false);

  const [offsetMs, setOffsetMs] = useState(-80);
  const [vocalGain, setVocalGain] = useState(1.1);
  const [accompGain, setAccompGain] = useState(0.82);
  const [reverbPreset, setReverbPreset] = useState<ReverbPreset>("ktv");
  const [trimToVocal, setTrimToVocal] = useState(true);
  const [workTitle, setWorkTitle] = useState(`${take.song.title}`);

  const [exporting, setExporting] = useState(false);
  const [exportedRec, setExportedRec] = useState<RecordingMetadata | null>(null);

  useEffect(() => {
    let cancelled = false;
    const engine = new MixPreviewEngine();
    engineRef.current = engine;

    setLoading(true);
    setError(null);

    engine
      .load(
        api.songAudioUrl(take.song.id, "accompaniment"),
        take.vocalBlob,
        take.startOffsetSec
      )
      .then((dur) => {
        if (cancelled) return;
        setDuration(dur);
        setCurrentTime(take.startOffsetSec);
        engine.setOffsetMs(-80);
        engine.setVocalGain(1.1);
        engine.setAccompGain(0.82);
        engine.setReverbPreset("ktv");
        engine.onEnded(() => setIsPlaying(false));
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "试听载入失败");
        setLoading(false);
      });

    return () => {
      cancelled = true;
      engine.dispose();
      engineRef.current = null;
    };
  }, [take]);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const eng = engineRef.current;
      if (eng && eng.isPlaying()) {
        setCurrentTime(eng.getCurrentTime());
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const togglePlay = async () => {
    const eng = engineRef.current;
    if (!eng || loading) return;
    if (eng.isPlaying()) {
      eng.pause();
      setIsPlaying(false);
    } else {
      await eng.play();
      setIsPlaying(true);
    }
  };

  const handleOffsetChange = (val: number) => {
    const clamped = Math.max(-400, Math.min(400, val));
    setOffsetMs(clamped);
    engineRef.current?.setOffsetMs(clamped);
  };

  const handleVocalGain = (val: number) => {
    setVocalGain(val);
    engineRef.current?.setVocalGain(val);
  };

  const handleAccompGain = (val: number) => {
    setAccompGain(val);
    engineRef.current?.setAccompGain(val);
  };

  const handleReverb = (preset: ReverbPreset) => {
    setReverbPreset(preset);
    engineRef.current?.setReverbPreset(preset);
  };

  const handleExport = async () => {
    engineRef.current?.pause();
    setIsPlaying(false);
    setExporting(true);
    setError(null);
    try {
      const rec = await api.mixSong(take.song.id, {
        vocalBlob: take.vocalBlob,
        title: workTitle.trim() || take.song.title,
        startOffsetSec: take.startOffsetSec,
        offsetMs,
        vocalGain,
        accompGain,
        reverbPreset,
        trimToVocal,
      });
      setExportedRec(rec);
      onExported(rec);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成作品失败，请重试");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onBackToSing}
            className="p-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] text-zinc-300 hover:text-white transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h2 className="text-lg font-semibold text-white">调音台</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              {take.song.title} · 已录 {formatTime(take.durationSec)}
            </p>
          </div>
        </div>

        <button
          onClick={onBackToSing}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-zinc-200 transition cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          重唱一遍
        </button>
      </div>

      {/* Preview Card */}
      <div className="rounded-2xl border border-white/10 bg-[#121623] p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <button
              onClick={togglePlay}
              disabled={loading}
              className="w-11 h-11 rounded-2xl bg-teal-500 hover:bg-teal-400 flex items-center justify-center text-slate-950 shadow-lg shadow-teal-500/20 transition disabled:opacity-45 cursor-pointer"
            >
              {loading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-5 h-5" />
              ) : (
                <Play className="w-5 h-5 ml-0.5" />
              )}
            </button>
            <div>
              <p className="text-sm font-medium text-white">
                {loading ? "准备试听中..." : isPlaying ? "正在试听" : "试听效果"}
              </p>
              <p className="text-xs text-zinc-400">调整下方参数即可实时听到变化</p>
            </div>
          </div>

          <button
            onClick={() => {
              engineRef.current?.seek(take.startOffsetSec);
              setCurrentTime(take.startOffsetSec);
            }}
            className="text-xs px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-zinc-300 transition cursor-pointer"
          >
            回到开唱点 ({formatTime(take.startOffsetSec)})
          </button>
        </div>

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
            disabled={loading}
            onChange={(e) => {
              const s = parseFloat(e.target.value);
              setCurrentTime(s);
              engineRef.current?.seek(s);
            }}
            className="ktv-slider flex-1"
          />
          <span className="text-[11px] font-mono text-zinc-400 w-10">
            {formatTime(duration)}
          </span>
        </div>
      </div>

      {/* Controls Grid */}
      <div className="grid md:grid-cols-2 gap-4">
        <div className="rounded-2xl border border-white/10 bg-[#121623] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium text-white">人声对拍</h3>
              <p className="text-xs text-zinc-400 mt-0.5">感觉人声偏慢就往左拉</p>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-teal-500/15 border border-teal-400/30 font-mono text-xs text-teal-300">
              {offsetMs > 0 ? `+${offsetMs}` : offsetMs} ms
            </span>
          </div>

          <input
            type="range"
            min={-350}
            max={350}
            step={5}
            value={offsetMs}
            onChange={(e) => handleOffsetChange(parseInt(e.target.value, 10))}
            className="ktv-slider w-full"
          />

          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>提前</span>
            <span>标准</span>
            <span>延后</span>
          </div>

          <div className="flex items-center gap-1.5 pt-1">
            {[-20, -10, 0, 10, 20].map((step) => (
              <button
                key={step}
                type="button"
                onClick={() =>
                  step === 0 ? handleOffsetChange(0) : handleOffsetChange(offsetMs + step)
                }
                className="flex-1 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs text-zinc-300 transition cursor-pointer"
              >
                {step === 0 ? "归零" : step > 0 ? `+${step}` : `${step}`}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#121623] p-5 space-y-5">
          <h3 className="text-sm font-medium text-white">音量平衡</h3>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-300">人声</span>
              <span className="font-mono text-teal-300">{Math.round(vocalGain * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={2.2}
              step={0.05}
              value={vocalGain}
              onChange={(e) => handleVocalGain(parseFloat(e.target.value))}
              className="ktv-slider w-full"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-300">伴奏</span>
              <span className="font-mono text-sky-300">{Math.round(accompGain * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={accompGain}
              onChange={(e) => handleAccompGain(parseFloat(e.target.value))}
              className="ktv-slider w-full"
            />
          </div>
        </div>
      </div>

      {/* Reverb Presets */}
      <div className="rounded-2xl border border-white/10 bg-[#121623] p-5 space-y-3">
        <h3 className="text-sm font-medium text-white">声音空间</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {REVERB_PRESETS.map((p) => {
            const active = reverbPreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleReverb(p.id)}
                className={`text-left p-3.5 rounded-xl border transition cursor-pointer ${
                  active
                    ? "bg-teal-500/15 border-teal-400/60"
                    : "bg-black/25 border-white/8 hover:border-white/20"
                }`}
              >
                <div className={`text-sm font-medium ${active ? "text-teal-200" : "text-white"}`}>
                  {p.name}
                </div>
                <div className="text-[11px] text-zinc-400 mt-1">{p.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Export Bar */}
      <div className="rounded-2xl border border-white/10 bg-[#121623] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/8">
          <label className="inline-flex items-center gap-2.5 text-xs sm:text-sm text-zinc-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={trimToVocal}
              onChange={(e) => setTrimToVocal(e.target.checked)}
              className="rounded border-white/20 bg-black/40 accent-teal-500 w-4 h-4"
            />
            <span>只保留演唱片段（唱完后平滑淡出）</span>
          </label>
          <span className="text-xs font-mono text-zinc-400">
            预计时长{" "}
            <strong className="text-teal-300">
              {trimToVocal
                ? formatTime(
                    Math.min(
                      duration,
                      take.durationSec + (take.startOffsetSec <= 3 ? take.startOffsetSec : 2) + 2.5
                    )
                  )
                : formatTime(duration)}
            </strong>
          </span>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
          <div className="flex-1">
            <label className="block text-xs text-zinc-400 mb-1.5">作品名称</label>
            <input
              type="text"
              value={workTitle}
              onChange={(e) => setWorkTitle(e.target.value)}
              className="w-full rounded-xl bg-black/40 border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-teal-400/60"
            />
          </div>

          <button
            type="button"
            onClick={handleExport}
            disabled={exporting || loading}
            className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-sm font-semibold text-slate-950 shadow-lg shadow-teal-500/20 disabled:opacity-45 transition cursor-pointer"
          >
            {exporting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                正在生成作品...
              </>
            ) : (
              <span>生成作品</span>
            )}
          </button>
        </div>

        {error && (
          <div className="rounded-xl bg-red-500/15 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-200">
            {error}
          </div>
        )}

        {exportedRec && (
          <div className="rounded-xl bg-teal-500/12 border border-teal-400/30 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-teal-200 text-sm font-medium">
                <CheckCircle2 className="w-4 h-4 text-teal-400" />
                <span>已保存到「作品」：{exportedRec.title}</span>
              </div>
              <a
                href={api.recordingAudioUrl(exportedRec.id, true)}
                download
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-xs font-semibold text-slate-950 transition"
              >
                <Download className="w-3.5 h-3.5" />
                下载音频
              </a>
            </div>
            <audio
              controls
              src={api.recordingAudioUrl(exportedRec.id)}
              className="w-full h-10"
            />
          </div>
        )}
      </div>
    </div>
  );
};
