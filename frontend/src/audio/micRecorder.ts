import { encodeWavBlob } from "./wavEncoder";

/**
 * Clean uncompressed PCM WAV microphone recorder using Web Audio API.
 * Disables aggressive echoCancellation / AGC by default for cleaner singing vocals
 * (users wear headphones during recording), and exposes live RMS input level (0..1).
 */
export class MicRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;

  private chunks: Float32Array[] = [];
  private sampleRate = 44100;
  private recording = false;
  private timeDomainData = new Uint8Array(256);

  async prepare(): Promise<void> {
    if (this.stream) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch {
      // Fallback for browsers/devices rejecting custom constraints
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    this.sampleRate = this.ctx.sampleRate;

    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.timeDomainData = new Uint8Array(this.analyser.fftSize);

    // ScriptProcessorNode is universally supported across Safari/Chrome/Firefox
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1);
    this.silentGain = this.ctx.createGain();
    this.silentGain.gain.value = 0; // Never monitor mic back to speakers (avoids latency echo!)

    this.processor.onaudioprocess = (ev) => {
      if (!this.recording) return;
      const input = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(input));
    };

    this.source.connect(this.analyser);
    this.source.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.ctx.destination);
  }

  async start(): Promise<void> {
    await this.prepare();
    if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.chunks = [];
    this.recording = true;
  }

  stop(): { blob: Blob; durationSec: number } {
    this.recording = false;
    const totalSamples = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const durationSec = totalSamples / this.sampleRate;
    const blob = encodeWavBlob(this.chunks, this.sampleRate);
    this.chunks = [];
    return { blob, durationSec };
  }

  getInputLevel(): number {
    if (!this.analyser) return 0;
    this.analyser.getByteTimeDomainData(this.timeDomainData);
    let sumSq = 0;
    for (let i = 0; i < this.timeDomainData.length; i++) {
      const normalized = (this.timeDomainData[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / this.timeDomainData.length);
    return Math.min(1, rms * 3.8);
  }

  isRecording(): boolean {
    return this.recording;
  }

  dispose() {
    this.recording = false;
    try {
      this.processor?.disconnect();
      this.analyser?.disconnect();
      this.source?.disconnect();
      this.silentGain?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
