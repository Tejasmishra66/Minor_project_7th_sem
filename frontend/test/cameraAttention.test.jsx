// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AttentionMonitor } from "../src/attentionState.js";
import { CameraAttentionPanel } from "../src/cameraAttention.jsx";

function mockCamera() {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const landmarker = {
    detectForVideo: vi.fn(() => ({
      faceLandmarks: [[{}]],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
    })),
    close: vi.fn(),
  };
  return { track, stream, landmarker };
}

describe("live camera interview panel", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (callback) => window.setTimeout(() => callback(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (timer) => window.clearTimeout(timer));
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 2 });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });

  it("requests permission only after consent, calibrates, starts, and releases camera/model on unmount", async () => {
    const { track, stream, landmarker } = mockCamera();
    const getUserMediaImpl = vi.fn(async () => stream);
    const createLandmarkerImpl = vi.fn(async () => landmarker);
    const onStarted = vi.fn();
    const onFallback = vi.fn();
    const onWarningCount = vi.fn();
    const view = render(<CameraAttentionPanel getUserMediaImpl={getUserMediaImpl} createLandmarkerImpl={createLandmarkerImpl} onStarted={onStarted} onFallback={onFallback} onWarningCount={onWarningCount} />);

    expect(getUserMediaImpl).not.toHaveBeenCalled();
    expect(screen.getByText(/frames are analyzed in this browser/i)).toBeTruthy();
    expect(screen.getByText(/third attention reminder or leaving this browser tab/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enable camera & calibrate" }));
    await screen.findByRole("button", { name: "Calibrate & start interview" });
    expect(getUserMediaImpl).toHaveBeenCalledTimes(1);
    await expect(getUserMediaImpl.mock.results[0].value).resolves.toBe(stream);
    expect(createLandmarkerImpl).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Calibrate & start interview" }));
    await screen.findByRole("button", { name: "Start interview" }, { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: "Start interview" }));
    expect(onStarted).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getAllByText("Attention OK").length).toBeGreaterThan(0));
    expect(landmarker.detectForVideo).toHaveBeenCalled();

    view.unmount(); // same cleanup path used when completion navigates away from the interview
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(landmarker.close).toHaveBeenCalledTimes(1);
  });

  it("handles denied permission and offers voice-only continuation", async () => {
    const error = new DOMException("Permission denied", "NotAllowedError");
    const getUserMediaImpl = vi.fn(async () => { throw error; });
    const onFallback = vi.fn();
    render(<CameraAttentionPanel getUserMediaImpl={getUserMediaImpl} createLandmarkerImpl={vi.fn()} onFallback={onFallback} />);
    fireEvent.click(screen.getByRole("button", { name: "Enable camera & calibrate" }));
    expect((await screen.findByRole("alert")).textContent).toContain("permission was denied");
    fireEvent.click(screen.getByRole("button", { name: "Continue voice-only mode" }));
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("stops camera monitoring and signals cancellation on the third distinct warning", async () => {
    const { track, stream, landmarker } = mockCamera();
    let warningCount = 0;
    vi.spyOn(AttentionMonitor.prototype, "update").mockImplementation(function () {
      warningCount += 1;
      return { status: "multiple-faces", warningCount, baseline: this.baseline };
    });
    const onWarningLimitReached = vi.fn();
    render(<CameraAttentionPanel
      getUserMediaImpl={vi.fn(async () => stream)}
      createLandmarkerImpl={vi.fn(async () => landmarker)}
      onWarningLimitReached={onWarningLimitReached}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Enable camera & calibrate" }));
    fireEvent.click(await screen.findByRole("button", { name: "Calibrate & start interview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start interview" }, { timeout: 5000 }));

    await waitFor(() => expect(onWarningLimitReached).toHaveBeenCalledWith(3), { timeout: 3000 });
    expect(screen.getByText(/third attention reminder/i)).toBeTruthy();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(landmarker.close).toHaveBeenCalledTimes(1);
  });

  it("stops the camera and signals cancellation when the active interview tab becomes hidden", async () => {
    const { track, stream, landmarker } = mockCamera();
    const onTabHidden = vi.fn();
    render(<CameraAttentionPanel
      getUserMediaImpl={vi.fn(async () => stream)}
      createLandmarkerImpl={vi.fn(async () => landmarker)}
      onTabHidden={onTabHidden}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Enable camera & calibrate" }));
    fireEvent.click(await screen.findByRole("button", { name: "Calibrate & start interview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start interview" }, { timeout: 5000 }));

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));

    expect(onTabHidden).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/interview ended because the browser tab became hidden/i)).toBeTruthy();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(landmarker.close).toHaveBeenCalledTimes(1);
  });
});
