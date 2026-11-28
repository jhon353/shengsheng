import type { ReverbPreset } from "../types";

/**
 * Real-time Web Audio Preview Engine for Mix Studio.
 * Lets the user hear vocal latency alignment (-350ms..+350ms), volume balance,
 * and KTV reverb presets instantaneously before exporting with FFmpeg.
 */
export class MixPreviewEngine {
  private ctx: AudioContext | null = null;
  private accompBuffer: AudioBuffer | null = null;
  private vocalBuffer: AudioBuffer | null = null;

  private accompSource: AudioBufferSourceNode | null = null;
  private vocalSource: AudioBufferSourceNode | null = null;

  private accompGainNode: GainNode | null = null;
  private vocalDryGain: GainNode | null = null;
  private vocalWetGain: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private vocalMasterGain: GainNode | null = null;

  private playing = false;
  private startCtxTime = 0;
  private pauseOffset = 0;
  private startOffsetSec = 0;
  private offsetMs = 0;
  private vocalGain = 1.0;
  private accompGain = 0.85;
  private reverbPreset: ReverbPreset = "ktv";

  private irCache: Partial<Record<ReverbPreset, AudioBuffer>> = {};
  private onEndedCb: (() => void) | null = null;
  private endTimer: number | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.accompGainNode = this.ctx.createGain();
      this.accompGainNode.gain.value = this.accompGain;
      this.accompGainNode.connect(this.ctx.destination);

      this.vocalMasterGain = this.ctx.createGain();
      this.vocalMasterGain.gain.value = this.vocalGain;
      this.vocalMasterGain.connect(this.ctx.destination);

      this.vocalDryGain = this.ctx.createGain();
      this.vocalDryGain.connect(this.vocalMasterGain);

      this.convolver = this.ctx.createConvolver();
      this.vocalWetGain = this.ctx.createGain();
      this.convolver.connect(this.vocalWetGain);
      this.vocalWetGain.connect(this.vocalMasterGain);

      this.applyReverbPreset(this.reverbPreset);
    }
    return this.ctx;
  }

  private buildImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return impulse;
  }

  private applyReverbPreset(preset: ReverbPreset) {
    this.reverbPreset = preset;
    if (!this.ctx || !this.convolver || !this.vocalDryGain || !this.vocalWetGain) return;

    const settings: Record<ReverbPreset, { dry: number; wet: number; dur: number; decay: number }> = {
      dry: { dry: 1.0, wet: 0.0, dur: 0.1, decay: 4.0 },
      studio: { dry: 0.92, wet: 0.22, dur: 0.9, decay: 3.2 },
      ktv: { dry: 0.85, wet: 0.38, dur: 1.6, decay: 2.5 },
      hall: { dry: 0.78, wet: 0.55, dur: 2.6, decay: 2.0 },
    };

    const cfg = settings[preset];
    if (!this.irCache[preset]) {
      this.irCache[preset] = this.buildImpulseResponse(this.ctx, cfg.dur, cfg.decay);
    }
    this.convolver.buffer = this.irCache[preset]!;
    this.vocalDryGain.gain.setTargetAtTime(cfg.dry, this.ctx.currentTime, 0.02);
    this.vocalWetGain.gain.setTargetAtTime(cfg.wet, this.ctx.currentTime, 0.02);
  }

  async load(accompUrl: string, vocalBlob: Blob, startOffsetSec: number): Promise<number> {
    this.stop();
    const ctx = this.ensureContext();
    this.startOffsetSec = startOffsetSec;

    const [accBuf, voxBuf] = await Promise.all([
      fetch(accompUrl).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)),
      vocalBlob.arrayBuffer().then((b) => ctx.decodeAudioData(b)),
    ]);

    this.accompBuffer = accBuf;
    this.vocalBuffer = voxBuf;
    this.pauseOffset = Math.max(0, startOffsetSec);
    return accBuf.duration;
  }

  getDuration(): number {
    return this.accompBuffer?.duration ?? 0;
  }

  getCurrentTime(): number {
    if (!this.ctx || !this.accompBuffer) return 0;
    if (!this.playing) return this.pauseOffset;
    const elapsed = this.ctx.currentTime - this.startCtxTime;
    return Math.min(this.accompBuffer.duration, Math.max(0, this.pauseOffset + elapsed));
  }

  isPlaying(): boolean {
    return this.playing;
  }

  setOffsetMs(ms: number) {
    this.offsetMs = ms;
    if (this.playing) {
      const pos = this.getCurrentTime();
      void this.play(pos);
    }
  }

  setVocalGain(gain: number) {
    this.vocalGain = gain;
    if (this.vocalMasterGain && this.ctx) {
      this.vocalMasterGain.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.02);
    }
  }

  setAccompGain(gain: number) {
    this.accompGain = gain;
    if (this.accompGainNode && this.ctx) {
      this.accompGainNode.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.02);
    }
  }

  setReverbPreset(preset: ReverbPreset) {
    this.applyReverbPreset(preset);
  }

  onEnded(cb: (() => void) | null) {
    this.onEndedCb = cb;
  }

  async play(fromOffset?: number): Promise<void> {
    if (!this.accompBuffer || !this.vocalBuffer) return;
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      if (nav.audioSession) {
        nav.audioSession.type = "playback";
      }
    } catch {}
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const playPos =
      fromOffset !== undefined
        ? Math.max(0, Math.min(this.accompBuffer.duration, fromOffset))
        : this.pauseOffset;

    this.stopSources();
    this.pauseOffset = playPos >= this.accompBuffer.duration - 0.05 ? this.startOffsetSec : playPos;

    const now = ctx.currentTime + 0.03;
    this.startCtxTime = now;

    // 1) Accompaniment starts at playPos
    const accSrc = ctx.createBufferSource();
    accSrc.buffer = this.accompBuffer;
    accSrc.connect(this.accompGainNode!);
    accSrc.start(now, this.pauseOffset);
    this.accompSource = accSrc;

    // 2) Vocal sits on song timeline at `vocalTimelineStart = startOffsetSec + offsetMs/1000`
    const vocalTimelineStart = this.startOffsetSec + this.offsetMs / 1000;
    const relativeToPlayPos = vocalTimelineStart - this.pauseOffset;

    const voxSrc = ctx.createBufferSource();
    voxSrc.buffer = this.vocalBuffer;
    voxSrc.connect(this.vocalDryGain!);
    voxSrc.connect(this.convolver!);

    if (relativeToPlayPos >= 0) {
      // Vocal starts in the future relative to playPos
      voxSrc.start(now + relativeToPlayPos, 0);
      this.vocalSource = voxSrc;
    } else {
      // We are already past vocalTimelineStart, seek into vocal buffer
      const vocalOffset = -relativeToPlayPos;
      if (vocalOffset < this.vocalBuffer.duration) {
        voxSrc.start(now, vocalOffset);
        this.vocalSource = voxSrc;
      }
    }

    this.playing = true;

    const remainingMs = Math.max(50, (this.accompBuffer.duration - this.pauseOffset) * 1000 + 100);
    this.clearTimer();
    this.endTimer = window.setTimeout(() => {
      if (this.playing && this.getCurrentTime() >= this.getDuration() - 0.1) {
        this.playing = false;
        this.pauseOffset = this.startOffsetSec;
        this.stopSources();
        this.onEndedCb?.();
      }
    }, remainingMs);
  }

  pause() {
    if (!this.playing) return;
    this.pauseOffset = this.getCurrentTime();
    this.playing = false;
    this.stopSources();
  }

  stop() {
    this.playing = false;
    this.pauseOffset = this.startOffsetSec;
    this.stopSources();
  }

  async seek(sec: number) {
    const clamped = Math.max(0, Math.min(this.getDuration(), sec));
    if (this.playing) {
      await this.play(clamped);
    } else {
      this.pauseOffset = clamped;
    }
  }

  private clearTimer() {
    if (this.endTimer !== null) {
      window.clearTimeout(this.endTimer);
      this.endTimer = null;
    }
  }

  private stopSources() {
    this.clearTimer();
    try {
      this.accompSource?.stop();
    } catch {}
    try {
      this.vocalSource?.stop();
    } catch {}
    this.accompSource?.disconnect();
    this.vocalSource?.disconnect();
    this.accompSource = null;
    this.vocalSource = null;
  }

  dispose() {
    this.stop();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
