import React from "react";
import { Disc3, Download, Trash2 } from "lucide-react";
import { api } from "../api/client";
import type { RecordingMetadata } from "../types";
import { formatDate, formatTime, REVERB_PRESETS } from "../utils/format";

interface Props {
  recordings: RecordingMetadata[];
  onDelete: (id: string) => void;
}

export const RecordingsPanel: React.FC<Props> = ({ recordings, onDelete }) => {
  if (recordings.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-16 text-center space-y-2">
        <Disc3 className="w-9 h-9 mx-auto text-zinc-600" />
        <p className="text-sm font-medium text-zinc-300">还没有录制作品</p>
        <p className="text-xs text-zinc-500">
          去曲库挑一首歌录完保存后，作品就会收藏在这里
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-3.5">
      {recordings.map((rec) => {
        const presetName =
          REVERB_PRESETS.find((p) => p.id === rec.reverb_preset)?.name ?? rec.reverb_preset;
        return (
          <div
            key={rec.id}
            className="rounded-2xl border border-white/10 bg-[#121623] p-4 sm:p-5 space-y-3 hover:border-white/20 transition"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-medium text-white truncate">{rec.title}</h3>
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 mt-1">
                  <span>{rec.song_title} · {rec.song_artist}</span>
                  <span>·</span>
                  <span className="font-mono">{formatTime(rec.duration)}</span>
                  <span>·</span>
                  <span className="px-2 py-0.5 rounded bg-white/8 text-zinc-300">
                    {presetName}
                  </span>
                  <span>·</span>
                  <span>{formatDate(rec.created_at)}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={api.recordingAudioUrl(rec.id, true)}
                  download
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-500/20 hover:bg-teal-500 text-teal-200 hover:text-slate-950 text-xs font-medium transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  下载
                </a>
                <button
                  onClick={() => onDelete(rec.id)}
                  className="p-2 rounded-xl bg-white/5 hover:bg-red-500/20 text-zinc-400 hover:text-red-300 transition cursor-pointer"
                  title="删除作品"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            <audio
              controls
              preload="none"
              src={api.recordingAudioUrl(rec.id)}
              className="w-full h-10"
            />
          </div>
        );
      })}
    </div>
  );
};
