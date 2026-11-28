/**
 * Sample-accurate dual-track Web Audio playback engine for Karaoke.
 * Includes iOS Safari synchronous unlock & AudioSession management so playback
 * works reliably on iPhone speakers, wired earphones, and AirPods.
 */
export class KtvPlaybackEngine {
  private ctx: AudioContext | null = null;
  private accompBuffer: AudioBuffer | null = null;
  private vocalsBuffer: AudioBuffer | null = null;

  private accompSource: AudioBufferSourceNode | null = null;
  private vocalsSource: AudioBufferSourceNode | null = null;
  private accompGain: GainNode | null = null;
  private vocalsGain: GainNode | null = null;
  private masterGain: GainNode | null = null;

  private playing = false;
  private startCtxTime = 0;
  private pauseOffset = 0;
  private vocalLevel = 0;
  private masterVolume = 0.9;
  private onEndedCallback: (() => void) | null = null;
  private endCheckTimer: number | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.masterGain.connect(this.ctx.destination);

      this.accompGain = this.ctx.createGain();
      this.accompGain.gain.value = 1.0;
      this.accompGain.connect(this.masterGain);

      this.vocalsGain = this.ctx.createGain();
      this.vocalsGain.gain.value = this.vocalLevel;
      this.vocalsGain.connect(this.masterGain);
    }
    return this.ctx;
  }

  getContext(): AudioContext {
    return this.ensureContext();
  }

  /**
   * MUST be called synchronously inside a user click/tap handler before any await.
   * Unlocks iOS Safari AudioContext and configures Web AudioSession so sound plays
   * even when the iPhone hardware mute switch is enabled.
   */
  unlock(mode: "playback" | "play-and-record" = "playback") {
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      if (nav.audioSession) {
        nav.audioSession.type = mode;
      }
    } catch {
      // Ignore if unsupported
    }

    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    try {
      const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silentBuf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore
    }
  }

  async load(accompUrl: string, vocalsUrl?: string): Promise<number> {
    this.stop();
    const ctx = this.ensureContext();

    const accompResp = await fetch(accompUrl);
    if (!accompResp.ok) {
      throw new Error("无法加载伴奏音轨");
    }
    const accompData = await accompResp.arrayBuffer();
    this.accompBuffer = await ctx.decodeAudioData(accompData);

    this.vocalsBuffer = null;
    if (vocalsUrl) {
      try {
        const voxResp = await fetch(vocalsUrl);
        if (voxResp.ok) {
          const voxData = await voxResp.arrayBuffer();
          this.vocalsBuffer = await ctx.decodeAudioData(voxData);
        }
      } catch {
        this.vocalsBuffer = null;
      }
    }

    this.pauseOffset = 0;
    return this.accompBuffer.duration;
  }

  getAccompanimentBuffer(): AudioBuffer | null {
    return this.accompBuffer;
  }

  getDuration(): number {
    return this.accompBuffer?.duration ?? 0;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getCurrentTime(): number {
    if (!this.ctx || !this.accompBuffer) return 0;
    if (!this.playing) return this.pauseOffset;
    const latency =
      (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ||
      this.ctx.baseLatency ||
      0;
    const elapsed = this.ctx.currentTime - this.startCtxTime - latency;
    return Math.min(this.accompBuffer.duration, Math.max(0, this.pauseOffset + elapsed));
  }

  setVocalLevel(level: number) {
    this.vocalLevel = Math.max(0, Math.min(1, level));
    if (this.vocalsGain && this.ctx) {
      this.vocalsGain.gain.setTargetAtTime(this.vocalLevel, this.ctx.currentTime, 0.02);
    }
  }

  setMasterVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(1.2, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  onEnded(cb: (() => void) | null) {
    this.onEndedCallback = cb;
  }

  async play(fromOffset?: number): Promise<void> {
    if (!this.accompBuffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const offset =
      fromOffset !== undefined
        ? Math.max(0, Math.min(this.accompBuffer.duration, fromOffset))
        : this.pauseOffset;

    this.stopSources();
    this.pauseOffset = offset >= this.accompBuffer.duration - 0.05 ? 0 : offset;

    const now = ctx.currentTime + 0.02;
    this.startCtxTime = now;

    const accSrc = ctx.createBufferSource();
    accSrc.buffer = this.accompBuffer;
    accSrc.connect(this.accompGain!);
    accSrc.start(now, this.pauseOffset);
    this.accompSource = accSrc;

    if (this.vocalsBuffer) {
      const voxSrc = ctx.createBufferSource();
      voxSrc.buffer = this.vocalsBuffer;
      voxSrc.connect(this.vocalsGain!);
      voxSrc.start(now, this.pauseOffset);
      this.vocalsSource = voxSrc;
    }

    this.playing = true;

    const remainingMs = Math.max(50, (this.accompBuffer.duration - this.pauseOffset) * 1000 + 80);
    this.clearEndTimer();
    this.endCheckTimer = window.setTimeout(() => {
      if (this.playing && this.getCurrentTime() >= this.getDuration() - 0.08) {
        this.playing = false;
        this.pauseOffset = this.getDuration();
        this.stopSources();
        this.onEndedCallback?.();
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
    this.pauseOffset = 0;
    this.stopSources();
  }

  async seek(seconds: number) {
    const clamped = Math.max(0, Math.min(this.getDuration(), seconds));
    if (this.playing) {
      await this.play(clamped);
    } else {
      this.pauseOffset = clamped;
    }
  }

  private clearEndTimer() {
    if (this.endCheckTimer !== null) {
      window.clearTimeout(this.endCheckTimer);
      this.endCheckTimer = null;
    }
  }

  private stopSources() {
    this.clearEndTimer();
    try {
      this.accompSource?.stop();
    } catch {
      // ignore
    }
    try {
      this.vocalsSource?.stop();
    } catch {
      // ignore
    }
    this.accompSource?.disconnect();
    this.vocalsSource?.disconnect();
    this.accompSource = null;
    this.vocalsSource = null;
  }

  dispose() {
    this.stop();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
