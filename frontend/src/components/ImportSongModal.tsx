import React, { useRef, useState } from "react";
import { FileAudio, Link2, Loader2, Upload, X } from "lucide-react";
import { api } from "../api/client";
import type { JobStatus } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
  onJobStarted: (job: JobStatus) => void;
}

export const ImportSongModal: React.FC<Props> = ({ open, onClose, onJobStarted }) => {
  const [tab, setTab] = useState<"url" | "upload">("url");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [lyricsMode, setLyricsMode] = useState<"auto" | "whisper" | "lrclib" | "none">("auto");
  const [keepMv, setKeepMv] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      let job: JobStatus;
      if (tab === "url") {
        if (!url.trim()) {
          throw new Error("请粘贴视频或歌曲链接");
        }
        job = await api.importUrl({
          url: url.trim(),
          title: title.trim() || undefined,
          artist: artist.trim() || undefined,
          lyrics_mode: lyricsMode,
          keep_mv: keepMv,
        });
      } else {
        if (!file) {
          throw new Error("请先选择一个本地音频或视频文件");
        }
        const form = new FormData();
        form.append("file", file);
        if (title.trim()) form.append("title", title.trim());
        if (artist.trim()) form.append("artist", artist.trim());
        form.append("lyrics_mode", lyricsMode);
        job = await api.uploadSong(form);
      }

      onJobStarted(job);
      setUrl("");
      setFile(null);
      setTitle("");
      setArtist("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#121622] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div>
            <h2 className="text-base font-semibold text-white">导入歌曲</h2>
            <p className="text-xs text-zinc-400 mt-0.5">自动提取伴奏并匹配歌词</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 pt-5">
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/40 border border-white/5">
            <button
              type="button"
              onClick={() => {
                setTab("url");
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 py-2 text-xs sm:text-sm font-medium rounded-lg transition ${
                tab === "url" ? "bg-white/12 text-white" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Link2 className="w-4 h-4" />
              粘贴链接
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("upload");
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 py-2 text-xs sm:text-sm font-medium rounded-lg transition ${
                tab === "upload" ? "bg-white/12 text-white" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Upload className="w-4 h-4" />
              本地文件
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {tab === "url" ? (
            <div>
              <label className="block text-xs text-zinc-300 mb-1.5">
                视频链接（支持 B站、YouTube）
              </label>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.bilibili.com/video/BV... 或 https://youtu.be/..."
                className="w-full rounded-xl bg-black/40 border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-teal-400/70"
                autoFocus
              />
              <label className="mt-2.5 inline-flex items-center gap-2 text-xs text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={keepMv}
                  onChange={(e) => setKeepMv(e.target.checked)}
                  className="rounded border-white/20 bg-black/40 accent-teal-500 w-3.5 h-3.5"
                />
                <span>保留 MV 画面</span>
              </label>
            </div>
          ) : (
            <div>
              <label className="block text-xs text-zinc-300 mb-1.5">选择音频或视频文件</label>
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) setFile(f);
                }}
                className="cursor-pointer rounded-xl border border-dashed border-white/15 hover:border-teal-400/60 bg-black/30 p-6 text-center transition"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,video/*,.mp3,.wav,.m4a,.flac,.ogg,.mp4,.mkv"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                <FileAudio className="w-7 h-7 mx-auto mb-2 text-teal-400" />
                {file ? (
                  <div>
                    <p className="text-sm font-medium text-white truncate">{file.name}</p>
                    <p className="text-xs text-zinc-400 mt-1">
                      {(file.size / 1024 / 1024).toFixed(1)} MB · 点击更换
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm text-zinc-300">点击选择或拖拽文件到这里</p>
                    <p className="text-xs text-zinc-500 mt-1">支持常见音乐与视频格式</p>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">歌名（可选）</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="自动识别"
                className="w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-teal-400/70"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">歌手（可选）</label>
              <input
                type="text"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                placeholder="自动识别"
                className="w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-teal-400/70"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-300 mb-1.5">歌词方式</label>
            <select
              value={lyricsMode}
              onChange={(e) =>
                setLyricsMode(e.target.value as "auto" | "whisper" | "lrclib" | "none")
              }
              className="w-full rounded-xl bg-black/40 border border-white/10 px-3.5 py-2.5 text-sm text-zinc-200 focus:outline-none focus:border-teal-400/70"
            >
              <option value="auto" className="bg-[#121622]">自动匹配（推荐）</option>
              <option value="whisper" className="bg-[#121622]">语音听写（逐字高亮）</option>
              <option value="lrclib" className="bg-[#121622]">仅在线搜索</option>
              <option value="none" className="bg-[#121622]">暂不配歌词</option>
            </select>
          </div>

          {error && (
            <div className="rounded-xl bg-red-500/15 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-200">
              {error}
            </div>
          )}

          <div className="pt-1 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-sm text-zinc-300 hover:bg-white/10 transition"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-slate-950 bg-teal-500 hover:bg-teal-400 disabled:opacity-50 transition cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  添加中...
                </>
              ) : (
                <span>开始制作伴奏</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
