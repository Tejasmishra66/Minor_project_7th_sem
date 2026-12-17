/** Approximate, local head-pose attention cues with time-based hysteresis. */
export const ATTENTION_THRESHOLDS = Object.freeze({
  yawDegrees: 25,
  pitchDegrees: 20,
  awayPersistenceMs: 2000,
  faceMissingGraceMs: 1400,
  returnPersistenceMs: 300,
});

export const ATTENTION_WARNING_LIMIT = 2;

export function exceedsAttentionWarningLimit(warningCount) {
  return warningCount > ATTENTION_WARNING_LIMIT;
}

const median = (numbers) => {
  const sorted = numbers.filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function headPoseFromMatrix(matrix) {
  const values = Array.isArray(matrix) ? matrix : matrix?.data;
  if (!values || values.length < 11) return null;
  // MediaPipe's 4x4 transform is row-major. We use absolute yaw/pitch deltas,
  // so mirrored preview orientation does not reverse the warning behavior.
  const radiansToDegrees = (radians) => {
    const degrees = radians * 180 / Math.PI;
    return Math.abs(degrees) < 1e-10 ? 0 : degrees;
  };
  return {
    yaw: radiansToDegrees(Math.atan2(values[2], values[10])),
    pitch: radiansToDegrees(Math.asin(Math.max(-1, Math.min(1, -values[6])))),
  };
}

export class AttentionMonitor {
  constructor(thresholds = ATTENTION_THRESHOLDS) {
    this.thresholds = { ...ATTENTION_THRESHOLDS, ...thresholds };
    this.baseline = null;
    this.status = "calibrating";
    this.warningCount = 0;
    this.noFaceSince = null;
    this.awaySince = null;
    this.returnSince = null;
  }

  calibrate(samples) {
    const valid = (samples || []).filter((sample) => Number.isFinite(sample?.yaw) && Number.isFinite(sample?.pitch));
    if (valid.length < 5) return false;
    this.baseline = {
      yaw: median(valid.map((sample) => sample.yaw)),
      pitch: median(valid.map((sample) => sample.pitch)),
    };
    this.noFaceSince = null;
    this.awaySince = null;
    this.returnSince = null;
    this.setStatus("attention-ok");
    return true;
  }

  setStatus(status) {
    const isWarning = ["looking-away", "no-face", "multiple-faces"].includes(status);
    if (isWarning && status !== this.status) this.warningCount += 1;
    this.status = status;
  }

  update({ faceCount = 0, pose = null } = {}, now = Date.now()) {
    if (faceCount > 1) {
      this.noFaceSince = null;
      this.awaySince = null;
      this.returnSince = null;
      this.setStatus("multiple-faces");
      return this.snapshot();
    }

    if (faceCount === 0) {
      this.awaySince = null;
      this.returnSince = null;
      if (this.noFaceSince === null) this.noFaceSince = now;
      if (now - this.noFaceSince >= this.thresholds.faceMissingGraceMs) this.setStatus("no-face");
      else if (this.status !== "no-face") this.setStatus("face-check");
      return this.snapshot();
    }

    this.noFaceSince = null;
    if (!this.baseline || !pose || !Number.isFinite(pose.yaw) || !Number.isFinite(pose.pitch)) {
      this.setStatus("calibrating");
      return this.snapshot();
    }

    const lookingAway = Math.abs(pose.yaw - this.baseline.yaw) > this.thresholds.yawDegrees
      || Math.abs(pose.pitch - this.baseline.pitch) > this.thresholds.pitchDegrees;
    if (lookingAway) {
      this.returnSince = null;
      if (this.awaySince === null) this.awaySince = now;
      if (now - this.awaySince >= this.thresholds.awayPersistenceMs) this.setStatus("looking-away");
      else if (this.status !== "looking-away") this.setStatus("attention-ok");
      return this.snapshot();
    }

    this.awaySince = null;
    if (this.status === "looking-away") {
      if (this.returnSince === null) this.returnSince = now;
      if (now - this.returnSince >= this.thresholds.returnPersistenceMs) {
        this.returnSince = null;
        this.setStatus("attention-ok");
      }
    } else {
      this.setStatus("attention-ok");
    }
    return this.snapshot();
  }

  snapshot() {
    return { status: this.status, warningCount: this.warningCount, baseline: this.baseline };
  }
}
