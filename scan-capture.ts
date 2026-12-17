import type { Resource } from "ziran";
import * as camera from "ziran/camera/camera";
import * as ocr from "ziran/ocr/ocr";
import type { DiaryInk } from "./handwriting";

export interface CaptureState {
  state: string;
  reason: string;
  preview?: Resource;
  blocks?: { date: string; text: string; ink: DiaryInk[] }[];
}
let current: CaptureState = { state: "closed", reason: "" };
let failed = false;
let captured = 0;
let capturedRotation = 0;
function cameraState(value: camera.Status): CaptureState {
  current = {
    state: value.state,
    reason: value.reason,
    preview: value.preview as Resource | undefined
  };
  return current;
}
export function openCapture(): CaptureState {
  ocr.cancel();
  captured = 0;
  failed = false;
  return cameraState(camera.open("back"));
}
export function pollCapture(): CaptureState {
  // Polling the camera would recycle the captured image provider slot. Keep the
  // camera session open, but pin its last polled frame throughout recognition.
  if (current.state === "ready" || failed) return current;
  if (current.state !== "processing") return cameraState(camera.poll());
  const status = ocr.poll();
  if (status.state === "working") return current;
  if (status.state !== "done" || !status.words) {
    failed = true;
    current = {
      ...current,
      state: status.state === "unavailable" ? "unavailable" : "error",
      reason: status.reason || "engine"
    };
    return current;
  }
  const result = ocr.extract(captured, status.words, capturedRotation);
  failed = result.state !== "done";
  current = {
    ...current,
    state: result.state === "done" ? "ready" : "error",
    reason: result.reason,
    blocks: result.blocks
  };
  return current;
}
export function capturePage(): CaptureState {
  if (current.state === "processing") return current;
  const live = camera.poll();
  failed = false;
  if (live.state !== "live" || !live.luma) return cameraState(live);
  captured = live.luma.__ziranImage;
  capturedRotation = live.rotation;
  const status = ocr.recognize(captured, capturedRotation);
  failed = status.state !== "working" && status.state !== "done";
  current = {
    state: failed ? "error" : "processing",
    reason: status.reason,
    preview: live.preview as Resource | undefined
  };
  return current;
}
export function resumeCapture(): CaptureState {
  if (current.state === "processing") return current;
  failed = false;
  captured = 0;
  return cameraState(camera.poll());
}
export function closeCapture(): CaptureState {
  ocr.cancel();
  camera.close();
  failed = false;
  captured = 0;
  current = { state: "closed", reason: "" };
  return current;
}
export function openCaptureSettings(): CaptureState {
  return cameraState(camera.openSettings());
}
