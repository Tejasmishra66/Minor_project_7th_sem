import { describe, expect, it, vi } from "vitest";
import { SpeechActivityTracker, startSpeechMetricsCapture } from "../src/speechMetrics.js";

describe("speech activity metrics", () => {
  it("counts meaningful internal pauses and speaking time without counting leading or trailing silence", () => {
    const tracker = new SpeechActivityTracker();
    tracker.update(true, 1000);
    tracker.update(true, 1500);
    tracker.update(false, 1800);
    tracker.update(false, 2100);
    tracker.update(true, 2600);
    tracker.update(true, 3100);
    tracker.update(false, 3500);
    tracker.finish();
    expect(tracker.finish()).toEqual({
      pause_count: 1,
      total_pause_seconds: 1.1,
      longest_pause_seconds: 1.1,
      speaking_duration_seconds: 1,
    });
  });

  it("ignores short gaps and handles an answer with no speech", () => {
    const shortGap = new SpeechActivityTracker();
    shortGap.update(true, 0);
    shortGap.update(false, 300);
    shortGap.update(false, 600);
    shortGap.update(true, 700);
    shortGap.finish();
    expect(shortGap.finish().pause_count).toBe(0);

    expect(new SpeechActivityTracker().finish()).toEqual({
      pause_count: 0,
      total_pause_seconds: 0,
      longest_pause_seconds: 0,
      speaking_duration_seconds: 0,
    });
  });

  it("measures microphone activity locally and releases the stream without retaining audio", async () => {
    let now = 1000;
    let amplitude = 0.1;
    let sample;
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    const analyser = {
      fftSize: 512,
      getFloatTimeDomainData: (samples) => samples.fill(amplitude),
      disconnect: vi.fn(),
    };
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const context = {
      createMediaStreamSource: vi.fn(() => source),
      createAnalyser: vi.fn(() => analyser),
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    class FakeAudioContext { constructor() { return context; } }
    const mediaDevices = { getUserMedia: vi.fn(async () => stream) };
    const clearInterval = vi.fn();
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal("setInterval", (callback) => { sample = callback; return 17; });
    vi.stubGlobal("clearInterval", clearInterval);

    try {
      const capture = await startSpeechMetricsCapture({ mediaDevices, AudioContextConstructor: FakeAudioContext });
      sample();
      now = 1500;
      sample();
      amplitude = 0;
      now = 1800;
      sample();
      now = 2100;
      sample();
      amplitude = 0.1;
      now = 2600;
      sample();
      now = 3100;
      sample();
      now = 3500;

      expect(await capture.stop()).toEqual({
        pause_count: 1,
        total_pause_seconds: 1.1,
        longest_pause_seconds: 1.1,
        speaking_duration_seconds: 1,
      });
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(context.close).toHaveBeenCalledTimes(1);
      expect(clearInterval).toHaveBeenCalledWith(17);
      expect(await capture.stop()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
