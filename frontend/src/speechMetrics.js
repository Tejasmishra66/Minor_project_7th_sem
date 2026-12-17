const PAUSE_THRESHOLD_MS = 800;
const SILENCE_HANGOVER_MS = 240;
const SAMPLE_INTERVAL_MS = 80;

function roundSeconds(milliseconds) {
  return Math.round((milliseconds / 1000) * 100) / 100;
}

export class SpeechActivityTracker {
  constructor() {
    this.isSpeaking = false;
    this.speechStartedAt = null;
    this.lastSpeechAt = null;
    this.speakingDurationMs = 0;
    this.pauseCount = 0;
    this.totalPauseMs = 0;
    this.longestPauseMs = 0;
  }

  update(isSpeech, now) {
    if (isSpeech) {
      if (!this.isSpeaking) {
        if (this.lastSpeechAt !== null) {
          const pauseDuration = now - this.lastSpeechAt;
          if (pauseDuration >= PAUSE_THRESHOLD_MS) {
            this.pauseCount += 1;
            this.totalPauseMs += pauseDuration;
            this.longestPauseMs = Math.max(this.longestPauseMs, pauseDuration);
          }
        }
        this.isSpeaking = true;
        this.speechStartedAt = now;
      }
      this.lastSpeechAt = now;
      return;
    }

    if (this.isSpeaking && now - this.lastSpeechAt >= SILENCE_HANGOVER_MS) {
      this.speakingDurationMs += this.lastSpeechAt - this.speechStartedAt;
      this.speechStartedAt = null;
      this.isSpeaking = false;
    }
  }

  finish() {
    if (this.isSpeaking) {
      this.speakingDurationMs += this.lastSpeechAt - this.speechStartedAt;
      this.isSpeaking = false;
      this.speechStartedAt = null;
    }
    return {
      pause_count: this.pauseCount,
      total_pause_seconds: roundSeconds(this.totalPauseMs),
      longest_pause_seconds: roundSeconds(this.longestPauseMs),
      speaking_duration_seconds: roundSeconds(this.speakingDurationMs),
    };
  }
}

export async function startSpeechMetricsCapture({
  mediaDevices = globalThis.navigator?.mediaDevices,
  AudioContextConstructor = globalThis.AudioContext || globalThis.webkitAudioContext,
} = {}) {
  if (!mediaDevices?.getUserMedia || !AudioContextConstructor) {
    throw new Error("Local microphone analysis is unavailable in this browser.");
  }

  const stream = await mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  let context;
  let source;
  let analyser;
  let intervalId;
  const tracker = new SpeechActivityTracker();

  try {
    context = new AudioContextConstructor();
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    await context.resume();
    const samples = new Float32Array(analyser.fftSize);
    intervalId = globalThis.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const rms = Math.sqrt(sum / samples.length);
      const threshold = tracker.isSpeaking ? 0.012 : 0.02;
      tracker.update(rms >= threshold, globalThis.performance.now());
    }, SAMPLE_INTERVAL_MS);
  } catch (error) {
    source?.disconnect?.();
    analyser?.disconnect?.();
    stream.getTracks().forEach((track) => track.stop());
    await context?.close?.();
    throw error;
  }

  let stopped = false;
  return {
    async stop() {
      if (stopped) return null;
      stopped = true;
      globalThis.clearInterval(intervalId);
      const metrics = tracker.finish();
      source.disconnect();
      analyser.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      await context.close();
      return metrics;
    },
  };
}
