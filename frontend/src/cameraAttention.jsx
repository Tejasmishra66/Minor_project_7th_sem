import React, { useEffect, useRef, useState } from "react";
import { ATTENTION_WARNING_LIMIT, AttentionMonitor, exceedsAttentionWarningLimit, headPoseFromMatrix } from "./attentionState.js";
import "./styles.css";

const FACE_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const MEDIAPIPE_WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm";

export async function createFaceLandmarker() {
  const { FaceLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
  const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
  const options = {
    baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: "GPU" },
    runningMode: "VIDEO",
    numFaces: 2,
    minFaceDetectionConfidence: 0.55,
    minFacePresenceConfidence: 0.55,
    minTrackingConfidence: 0.55,
    outputFacialTransformationMatrixes: true,
  };
  try {
    return await FaceLandmarker.createFromOptions(vision, options);
  } catch {
    // CPU is slower but keeps camera mode available when the browser/GPU delegate is unsupported.
    return FaceLandmarker.createFromOptions(vision, { ...options, baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate: "CPU" } });
  }
}

export async function requestCameraStream(mediaDevices = globalThis.navigator?.mediaDevices) {
  if (!mediaDevices?.getUserMedia) throw new Error("This browser does not provide camera access.");
  return mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
    audio: false,
  });
}

const STATUS_LABELS = {
  calibrating: "Calibrating approximate attention…",
  "attention-ok": "Attention OK",
  "face-check": "Checking for a face…",
  "looking-away": "Please look towards your screen.",
  "no-face": "Face not detected. Please position yourself in front of the camera.",
  "multiple-faces": "Multiple faces detected. Please ensure only the candidate is in the frame.",
};

function attentionWarningText(status) {
  if (status === "looking-away") return "ATTENTION WARNING — Please look towards your screen!";
  if (status === "no-face") return "Face not detected. Please position yourself in front of the camera.";
  if (status === "multiple-faces") return "Multiple faces detected. Please ensure only the candidate is in the frame.";
  return "";
}

function cameraErrorMessage(error) {
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
    return "Camera permission was denied. You can continue this interview in voice-only mode.";
  }
  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return "No camera was found. Connect a camera or continue in voice-only mode.";
  }
  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
    return "The camera is busy or unavailable. Close other camera apps or continue in voice-only mode.";
  }
  return "Camera monitoring could not start. You can continue in voice-only mode.";
}

export function CameraAttentionPanel({
  onStarted,
  onFallback,
  onWarningLimitReached = () => {},
  onTabHidden,
  onWarningCount = () => {},
  getUserMediaImpl = requestCameraStream,
  createLandmarkerImpl = createFaceLandmarker,
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const landmarkerRef = useRef(null);
  const frameRef = useRef(null);
  const mountedRef = useRef(false);
  const onTabHiddenRef = useRef(onTabHidden);
  onTabHiddenRef.current = onTabHidden;
  const phaseRef = useRef("idle");
  const trackerRef = useRef(new AttentionMonitor());
  const lastInferenceAtRef = useRef(0);
  const calibrationSamplesRef = useRef([]);
  const calibrationStartedAtRef = useRef(0);
  const [phase, setPhaseState] = useState("idle");
  const [attention, setAttention] = useState(trackerRef.current.snapshot());
  const [error, setError] = useState("");

  function setPhase(next) {
    phaseRef.current = next;
    setPhaseState(next);
  }

  function releaseCamera() {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    landmarkerRef.current?.close?.();
    landmarkerRef.current = null;
    const video = videoRef.current;
    if (video) {
      video.pause?.();
      video.srcObject = null;
    }
    streamRef.current?.getTracks?.().forEach((track) => track.stop());
    streamRef.current = null;
  }

  useEffect(() => {
    mountedRef.current = true;
    const stopForPageExit = () => releaseCamera();
    window.addEventListener("pagehide", stopForPageExit);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", stopForPageExit);
      releaseCamera();
    };
  }, []);

  useEffect(() => {
    if (phase !== "monitoring") return undefined;
    const handleVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return;
      releaseCamera();
      setPhase("tab-hidden");
      onTabHiddenRef.current?.();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [phase]);

  function inferLoop(now) {
    if (!mountedRef.current) return;
    frameRef.current = requestAnimationFrame(inferLoop);
    if (now - lastInferenceAtRef.current < 180) return;
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;
    if (!video || video.readyState < 2 || !landmarker) return;
    lastInferenceAtRef.current = now;

    try {
      const result = landmarker.detectForVideo(video, now);
      const faces = result.faceLandmarks || [];
      const matrix = result.facialTransformationMatrixes?.[0];
      const pose = faces.length === 1 ? headPoseFromMatrix(matrix) : null;
      const observation = { faceCount: faces.length, pose };

      if (phaseRef.current === "calibrating") {
        if (faces.length === 1 && pose && Math.abs(pose.yaw) < 50 && Math.abs(pose.pitch) < 35) {
          calibrationSamplesRef.current.push(pose);
        }
        const elapsed = now - calibrationStartedAtRef.current;
        if (elapsed >= 1000 && calibrationSamplesRef.current.length >= 5) {
          if (trackerRef.current.calibrate(calibrationSamplesRef.current)) {
            setAttention(trackerRef.current.snapshot());
            onWarningCount(0);
            setPhase("calibrated");
          }
        } else if (elapsed >= 6500) {
          setError("Calibration needs a clear, forward-facing view. Adjust your position and try again, or switch to voice-only mode.");
          setPhase("calibration-incomplete");
        }
      } else if (phaseRef.current === "monitoring") {
        const next = trackerRef.current.update(observation, now);
        setAttention(next);
        onWarningCount(next.warningCount);
        if (exceedsAttentionWarningLimit(next.warningCount)) {
          releaseCamera();
          setPhase("warning-limit");
          onWarningLimitReached(next.warningCount);
        }
      }
    } catch {
      releaseCamera();
      setError("Camera analysis stopped unexpectedly. You can continue in voice-only mode.");
      setPhase("error");
    }
  }

  async function enableCamera() {
    setError("");
    setPhase("requesting");
    try {
      const stream = await getUserMediaImpl();
      if (!mountedRef.current) {
        stream.getTracks?.().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      video.srcObject = stream;
      try { await video.play?.(); } catch { /* Inline preview may auto-start once the stream is ready. */ }
      setPhase("loading-model");
      const landmarker = await createLandmarkerImpl();
      if (!mountedRef.current) {
        landmarker.close?.();
        stream.getTracks?.().forEach((track) => track.stop());
        return;
      }
      landmarkerRef.current = landmarker;
      lastInferenceAtRef.current = 0;
      frameRef.current = requestAnimationFrame(inferLoop);
      setPhase("ready-to-calibrate");
    } catch (startError) {
      releaseCamera();
      setError(cameraErrorMessage(startError));
      setPhase("error");
    }
  }

  function calibrate() {
    setError("");
    calibrationSamplesRef.current = [];
    calibrationStartedAtRef.current = performance.now();
    trackerRef.current = new AttentionMonitor();
    setAttention(trackerRef.current.snapshot());
    setPhase("calibrating");
  }

  function startInterview() {
    setError("");
    setPhase("monitoring");
    onStarted?.();
  }

  function continueVoiceOnly() {
    releaseCamera();
    onFallback?.();
  }

  const live = ["requesting", "loading-model", "ready-to-calibrate", "calibrating", "calibration-incomplete", "calibrated", "monitoring"].includes(phase);
  const showStartGate = phase !== "monitoring";
  const warningStatus = ["looking-away", "no-face", "multiple-faces"].includes(attention.status);

  return <section className="camera-interview-panel" aria-label="Live camera interview">
    <div className="camera-panel-header">
      <div><p className="eyebrow">LIVE CAMERA MODE</p><h2>Approximate attention monitoring</h2></div>
      {phase === "monitoring" && !warningStatus && <span className="attention-pill attention-ok" role="status">Attention OK</span>}
    </div>
    {phase === "monitoring" && warningStatus && <div key={attention.status} className={`attention-alert attention-alert-${attention.status}`} role="alert" aria-live="assertive"><span className="attention-alert-icon" aria-hidden="true">!</span><strong>{attentionWarningText(attention.status)}</strong></div>}
    {phase !== "monitoring" && <p className="camera-disclosure">Camera frames are analyzed in this browser and are not recorded or sent to Gemini. MediaPipe sends general SDK usage metrics to Google. These approximate cues can be wrong; the third attention reminder or leaving this browser tab during the interview ends this practice session.</p>}
    {phase === "monitoring" && <p className="camera-disclosure">Camera frames are analyzed locally. The third attention reminder or making this browser tab hidden (including switching apps or minimizing the window) immediately ends this session.</p>}
    <div className="camera-preview-wrap" hidden={!live}><video ref={videoRef} className="camera-preview" autoPlay muted playsInline aria-label="Live webcam preview" /><span className="camera-live-badge">● LOCAL PREVIEW</span></div>
    {phase === "idle" && <div className="camera-actions"><button type="button" className="primary-button" onClick={enableCamera}>Enable camera & calibrate</button><button type="button" className="secondary-button" onClick={continueVoiceOnly}>Continue voice-only instead</button></div>}
    {phase === "requesting" && <p className="camera-progress" role="status">Waiting for camera permission…</p>}
    {phase === "loading-model" && <p className="camera-progress" role="status">Loading the on-device face model… your camera preview stays local.</p>}
    {phase === "ready-to-calibrate" && <div className="camera-calibration"><p>Center yourself in the preview and look towards your screen. We’ll use a short local sample as your neutral reference.</p><button type="button" className="primary-button" onClick={calibrate}>Calibrate & start interview</button></div>}
    {phase === "calibrating" && <p className="camera-progress" role="status">Calibrating for a moment. Keep a comfortable, forward-facing position.</p>}
    {phase === "calibration-incomplete" && <button type="button" className="secondary-button" onClick={calibrate}>Retry calibration</button>}
    {phase === "calibrated" && <div className="camera-actions"><span className="attention-pill attention-ok">Attention OK · ready</span><button type="button" className="primary-button" onClick={startInterview}>Start interview</button><button type="button" className="secondary-button" onClick={calibrate}>Recalibrate</button></div>}
    {phase === "monitoring" && <div className="camera-monitor-details"><p className={`attention-message ${warningStatus ? "attention-message-warning" : ""}`} role="status">{STATUS_LABELS[attention.status] || "Attention OK"}</p><p className="camera-warning-count">Attention reminders: {attention.warningCount} of {ATTENTION_WARNING_LIMIT + 1}<span>The third reminder cancels this interview. Cues are approximate and may be incorrect.</span></p><button type="button" className="secondary-button" onClick={continueVoiceOnly}>Turn off camera · continue voice-only</button></div>}
    {phase === "warning-limit" && <p className="camera-error" role="status">The attention reminder limit was reached. The camera has been turned off and the interview is being cancelled.</p>}
    {phase === "tab-hidden" && <p className="camera-error" role="status">This interview ended because the browser tab became hidden. The camera has been turned off.</p>}
    {error && <p className="camera-error" role="alert">{error}</p>}
    {phase === "error" && <button type="button" className="secondary-button" onClick={continueVoiceOnly}>Continue voice-only mode</button>}
    {showStartGate && phase !== "idle" && phase !== "error" && phase !== "warning-limit" && <button type="button" className="camera-text-fallback" onClick={continueVoiceOnly}>Cancel camera setup and use voice-only</button>}
  </section>;
}
