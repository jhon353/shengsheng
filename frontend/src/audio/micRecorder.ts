/**
 * Cross-platform microphone recorder powered by native MediaRecorder.
 * Works reliably on iOS Safari (built-in mic, wired earphones, AirPods),
 * Android Chrome, and Desktop browsers without conflicting AudioContexts
 * or deprecated ScriptProcessorNode bugs.
 */
export class MicRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;

  private chunks: Blob[] = [];
  private mimeType = "";
  private recording = false;
  private startedAtMs = 0;
  private timeDomainData = new Uint8Array(256);

  private pickMimeType(): string {
    if (typeof MediaRecorder === "undefined") return "";
    const candidates = [
      "audio/mp4",
      "audio/mp4;codecs=mp4a.40.2",
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
    ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
    return "";
  }

  async prepare(sharedAudioCtx?: AudioContext): Promise<void> {
    if (this.stream && this.stream.active) return;

    const isIOS =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: isIOS
          ? true
          : {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: 1,
            },
      });
    } catch {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }

    // Attach lightweight AnalyserNode to the shared AudioContext solely for VU level bars
    if (sharedAudioCtx) {
      try {
        this.source?.disconnect();
        this.analyser?.disconnect();
        this.source = sharedAudioCtx.createMediaStreamSource(this.stream);
        this.analyser = sharedAudioCtx.createAnalyser();
        this.analyser.fftSize = 512;
        this.timeDomainData = new Uint8Array(this.analyser.fftSize);
        this.source.connect(this.analyser);
      } catch {
        this.analyser = null;
      }
    }
  }

  async start(sharedAudioCtx?: AudioContext): Promise<void> {
    await this.prepare(sharedAudioCtx);
    if (!this.stream) {
      throw new Error("麦克风未就绪");
    }

    this.chunks = [];
    this.mimeType = this.pickMimeType();

    const options: MediaRecorderOptions = {};
    if (this.mimeType) {
      options.mimeType = this.mimeType;
    }
    options.audioBitsPerSecond = 192000;

    try {
      this.recorder = new MediaRecorder(this.stream, options);
    } catch {
      this.recorder = new MediaRecorder(this.stream);
      this.mimeType = this.recorder.mimeType || "";
    }

    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    this.startedAtMs = performance.now();
    this.recording = true;
    // Use 250ms timeslice so data flushes incrementally on iOS Safari
    this.recorder.start(250);
  }

  stop(): Promise<{ blob: Blob; durationSec: number }> {
    const rec = this.recorder;
    const elapsedSec = Math.max(0, (performance.now() - this.startedAtMs) / 1000);
    this.recording = false;

    if (!rec || rec.state === "inactive") {
      const type = this.mimeType || "audio/mp4";
      const blob = new Blob(this.chunks, { type });
      this.chunks = [];
      return Promise.resolve({ blob, durationSec: elapsedSec });
    }

    return new Promise((resolve) => {
      rec.onstop = () => {
        const finalType = rec.mimeType || this.mimeType || "audio/mp4";
        const blob = new Blob(this.chunks, { type: finalType });
        this.chunks = [];
        this.recorder = null;
        resolve({ blob, durationSec: elapsedSec });
      };
      try {
        rec.stop();
      } catch {
        const finalType = this.mimeType || "audio/mp4";
        const blob = new Blob(this.chunks, { type: finalType });
        this.chunks = [];
        this.recorder = null;
        resolve({ blob, durationSec: elapsedSec });
      }
    });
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
    return Math.min(1, rms * 4.2);
  }

  isRecording(): boolean {
    return this.recording;
  }

  dispose() {
    this.recording = false;
    try {
      if (this.recorder && this.recorder.state !== "inactive") {
        this.recorder.stop();
      }
    } catch {
      // ignore
    }
    this.recorder = null;
    try {
      this.analyser?.disconnect();
      this.source?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }
}
