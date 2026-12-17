import { describe, expect, it } from "vitest";
import { ATTENTION_WARNING_LIMIT, AttentionMonitor, exceedsAttentionWarningLimit, headPoseFromMatrix } from "../src/attentionState.js";

const forward = { yaw: 0, pitch: 0 };
const calibrate = (monitor) => {
  expect(monitor.calibrate(Array.from({ length: 7 }, () => forward))).toBe(true);
};

describe("approximate attention state", () => {
  it("only exceeds the reminder limit after the third warning event", () => {
    expect(ATTENTION_WARNING_LIMIT).toBe(2);
    expect(exceedsAttentionWarningLimit(2)).toBe(false);
    expect(exceedsAttentionWarningLimit(3)).toBe(true);
  });

  it("calibrates a neutral pose and reports one face as Attention OK", () => {
    const monitor = new AttentionMonitor();
    calibrate(monitor);
    expect(monitor.update({ faceCount: 1, pose: forward }, 100).status).toBe("attention-ok");
    expect(monitor.snapshot().warningCount).toBe(0);
  });

  it("distinguishes a missing face after its grace period", () => {
    const monitor = new AttentionMonitor();
    calibrate(monitor);
    expect(monitor.update({ faceCount: 0 }, 1000).status).toBe("face-check");
    expect(monitor.update({ faceCount: 0 }, 2399).status).toBe("face-check");
    expect(monitor.update({ faceCount: 0 }, 2400).status).toBe("no-face");
    expect(monitor.snapshot().warningCount).toBe(1);
    expect(monitor.update({ faceCount: 0 }, 3000).warningCount).toBe(1);
  });

  it("does not warn for a brief glance but warns after two continuous seconds away", () => {
    const monitor = new AttentionMonitor();
    calibrate(monitor);
    const away = { yaw: 32, pitch: 0 };
    expect(monitor.update({ faceCount: 1, pose: away }, 0).status).toBe("attention-ok");
    expect(monitor.update({ faceCount: 1, pose: forward }, 800).status).toBe("attention-ok");
    expect(monitor.update({ faceCount: 1, pose: away }, 1000).status).toBe("attention-ok");
    expect(monitor.update({ faceCount: 1, pose: away }, 2999).status).toBe("attention-ok");
    expect(monitor.update({ faceCount: 1, pose: away }, 3000).status).toBe("looking-away");
    expect(monitor.snapshot().warningCount).toBe(1);
  });

  it("clears an away warning after attention returns without affecting the count", () => {
    const monitor = new AttentionMonitor();
    calibrate(monitor);
    const away = { yaw: 31, pitch: 0 };
    monitor.update({ faceCount: 1, pose: away }, 0);
    monitor.update({ faceCount: 1, pose: away }, 2000);
    expect(monitor.snapshot().status).toBe("looking-away");
    expect(monitor.update({ faceCount: 1, pose: forward }, 2100).status).toBe("looking-away");
    expect(monitor.update({ faceCount: 1, pose: forward }, 2400).status).toBe("attention-ok");
    expect(monitor.snapshot().warningCount).toBe(1);
  });

  it("warns immediately for multiple faces and counts warning events, not frames", () => {
    const monitor = new AttentionMonitor();
    calibrate(monitor);
    expect(monitor.update({ faceCount: 2 }, 0).status).toBe("multiple-faces");
    expect(monitor.update({ faceCount: 2 }, 200).warningCount).toBe(1);
    monitor.update({ faceCount: 1, pose: forward }, 400);
    expect(monitor.update({ faceCount: 2 }, 600).warningCount).toBe(2);
  });

  it("extracts approximate yaw and pitch from MediaPipe's row-major pose matrix", () => {
    expect(headPoseFromMatrix({ rows: 4, columns: 4, data: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })).toEqual({ yaw: 0, pitch: 0 });
    expect(headPoseFromMatrix(null)).toBeNull();
  });
});
