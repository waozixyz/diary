import { signal } from "ziran";
import {
  openCapture,
  pollCapture,
  capturePage,
  resumeCapture,
  closeCapture,
  openCaptureSettings
} from "./scan-capture";
import type { CaptureState } from "./scan-capture";
import { dayName } from "./changes";
import { diaryEntryText } from "./records";
import { diaryInk } from "./handwriting";
import type { DiaryInk } from "./handwriting";

export interface ScanReview {
  date: string;
  day: number;
  text: string;
  ink: DiaryInk[];
  base: string | undefined;
  existingText: string;
  existingInk: DiaryInk[];
  mode: "" | "append" | "replace";
  saved: boolean;
  error: string;
}
export const capture = signal<CaptureState>({ state: "closed", reason: "" });
export const reviews = signal<ScanReview[]>([]);
export const scannedPages = signal(0),
  savedEntries = signal(0);
export const scanSaving = signal(false),
  discardAsked = signal(false);
export const discardTarget = signal("next");
let opened = false,
  waitingCapture = false,
  lastPoll = 0,
  activeScope = 0;
let readDay: ((day: number) => string | undefined) | undefined;
let saveDay:
  | ((
      day: number,
      base: string,
      text: string,
      ink?: DiaryInk[]
    ) => string | (() => string))
  | undefined;
let write: { index: number; poll: () => string } | undefined;

export function scanDate(value: string): number {
  if (value.length !== 10 || value[4] !== "-" || value[7] !== "-") return 0;
  const day = Number(value.slice(0, 4) + value.slice(5, 7) + value.slice(8));
  return dayName(day) === value ? day : 0;
}
export function bindScan(
  scope: number,
  read: (day: number) => string | undefined,
  save: (
    day: number,
    base: string,
    text: string,
    ink?: DiaryInk[]
  ) => string | (() => string)
) {
  if (activeScope !== 0 && activeScope !== scope) {
    closeScan();
    return;
  }
  activeScope = scope;
  readDay = read;
  saveDay = save;
}
export function openScan() {
  closeScan();
  opened = true;
  lastPoll = 0;
  scannedPages.value = 0;
  savedEntries.value = 0;
  capture.value = openCapture();
}
export function closeScan(): boolean {
  const changed = opened;
  if (opened) closeCapture();
  opened = false;
  waitingCapture = false;
  activeScope = 0;
  reviews.value = [];
  scanSaving.value = false;
  discardAsked.value = false;
  readDay = undefined;
  saveDay = undefined;
  write = undefined;
  return changed;
}
export function allowCamera() {
  capture.value = openCaptureSettings();
}
export function retryCapture() {
  if (!opened || scanSaving.value) return;
  closeCapture();
  waitingCapture = false;
  capture.value = openCapture();
}
export function refreshReview(index: number) {
  const entry = reviews.value[index];
  if (!entry || entry.saved || scanSaving.value) return;
  entry.day = 0;
  entry.base = undefined;
  entry.existingText = "";
  entry.existingInk = [];
  entry.mode = "";
  entry.error = "";
  reviews.value = reviews.value.slice();
}
export function takePage() {
  if (!opened || scanSaving.value || waitingCapture || reviews.value.length) return;
  waitingCapture = true;
  capture.value = capturePage();
}
export function editReview(index: number, field: "date" | "text", value: string) {
  const entry = reviews.value[index];
  if (!entry || entry.saved || scanSaving.value) return;
  entry[field] = value;
  entry.error = "";
  if (field === "date") {
    entry.day = 0;
    entry.base = undefined;
    entry.existingText = "";
    entry.existingInk = [];
    entry.mode = "";
  }
  reviews.value = reviews.value.slice();
}
export function chooseReviewMode(index: number, mode: "append" | "replace") {
  const entry = reviews.value[index];
  if (!entry || entry.saved || scanSaving.value) return;
  entry.mode = mode;
  entry.error = "";
  reviews.value = reviews.value.slice();
}
function saved(index: number, status: string) {
  const entry = reviews.value[index];
  if (entry) {
    if (status === "ok") {
      entry.saved = true;
      savedEntries.value++;
    } else
      entry.error =
        status === "conflict" ? "diary_scan_conflict" : "diary_scan_save_failed";
    reviews.value = reviews.value.slice();
  }
  scanSaving.value = false;
}
export function saveReview(index: number) {
  const entry = reviews.value[index],
    save = saveDay;
  if (
    !entry ||
    entry.saved ||
    scanSaving.value ||
    entry.day === 0 ||
    entry.base === undefined ||
    !save
  )
    return;
  if (
    entry.mode === "" &&
    (entry.existingText !== "" || entry.existingInk.length > 0)
  ) {
    entry.error = "diary_scan_choose_mode";
    reviews.value = reviews.value.slice();
    return;
  }
  const append = entry.mode === "append";
  const text =
    append && entry.existingText !== ""
      ? entry.existingText + (entry.text === "" ? "" : "\n\n" + entry.text)
      : entry.text;
  const ink = append ? entry.existingInk.concat(entry.ink) : entry.ink;
  scanSaving.value = true;
  const result = save(entry.day, entry.base, text, ink);
  if (typeof result === "string") saved(index, result);
  else write = { index, poll: result };
}
export function nextScanPage(discard = false) {
  if (scanSaving.value || waitingCapture) return;
  if (!discard && reviews.value.some((entry) => !entry.saved)) {
    discardTarget.value = "next";
    discardAsked.value = true;
    return;
  }
  reviews.value = [];
  discardAsked.value = false;
  if (opened) capture.value = resumeCapture();
}
export function requestScanClose(): boolean {
  if (scanSaving.value) return false;
  if (reviews.value.some((entry) => !entry.saved)) {
    discardTarget.value = "close";
    discardAsked.value = true;
    return false;
  }
  return true;
}
export function scanFrame(): boolean {
  if (!opened) return false;
  let changed = false;
  if (write) {
    const status = write.poll();
    if (status !== "pending") {
      saved(write.index, status);
      write = undefined;
      changed = true;
    }
  }
  if (Date.now() - lastPoll >= 100) {
    lastPoll = Date.now();
    const state = pollCapture();
    capture.value = state;
    changed = true;
    if (waitingCapture && state.state === "ready") {
      waitingCapture = false;
      scannedPages.value++;
      reviews.value = (state.blocks ?? []).map((block) => ({
        date: block.date,
        day: 0,
        text: block.text,
        ink: block.ink,
        base: undefined,
        existingText: "",
        existingInk: [],
        mode: "",
        saved: false,
        error: ""
      }));
    } else if (
      state.state === "error" ||
      state.state === "unavailable" ||
      state.state === "denied"
    )
      waitingCapture = false;
  }
  const read = readDay;
  for (const entry of reviews.value) {
    if (entry.saved || entry.base !== undefined || !read) continue;
    const day = scanDate(entry.date);
    if (day === 0) continue;
    // Keep the exact reviewed base until Save so concurrent edits conflict.
    const base = read(day);
    if (base === undefined) continue;
    const text = base === "" ? "" : diaryEntryText(base, day);
    if (text === undefined) {
      entry.error = "diary_scan_save_failed";
      continue;
    }
    entry.day = day;
    entry.base = base;
    entry.existingText = text;
    entry.existingInk = diaryInk(base);
    changed = true;
  }
  if (changed) reviews.value = reviews.value.slice();
  return changed;
}
