import { parseJson } from "ziran";
import { isObject } from "ziran/json/json";
import { sha256 } from "ziran/crypto/sha256";
import { diaryEntryMarkdown } from "./gallery";
import { diaryDayEntry } from "./records";

// The open day's text while it is typed: one device-only record per account,
// replaced as typing goes on and removed once a version holds the same text.
// `known` holds the SHA-256 of each day text this device had saved or was
// saving when the draft was written, so a stored text outside it came from
// somewhere else.
export interface DiaryDraft {
  date: number;
  text: string;
  known: string[];
}

export const diaryDraftFile = "draft-v1.json";

export function encodeDiaryDraft(draft: DiaryDraft): string {
  return JSON.stringify({ version: 1, date: draft.date, text: draft.text, known: draft.known });
}

export function decodeDiaryDraft(content: string): DiaryDraft | undefined {
  const parsed = parseJson(content);
  const value = parsed.value;
  if (
    !parsed.ok ||
    !isObject(value) ||
    value.version !== 1 ||
    typeof value.date !== "number" ||
    typeof value.text !== "string" ||
    !Array.isArray(value.known)
  ) {
    return undefined;
  }
  const known: string[] = [];
  for (const item of value.known) {
    if (typeof item !== "string") {
      return undefined;
    }
    known.push(item);
  }
  return { date: value.date, text: value.text, known };
}

// The day's stored text as the editor shows it, or undefined if unreadable.
export function storedDiaryText(document: string, date: number): string | undefined {
  if (document === "") {
    return "";
  }
  const entry = diaryDayEntry(document, date);
  return entry === undefined ? undefined : diaryEntryMarkdown(entry.text, entry.photos);
}

// The text to open the day with: undefined when the stored version already
// holds the draft, also as a part of a longer text. If the stored text changed
// elsewhere since the draft began, keep both, the stored text first, as Diary
// reconciles offline days.
export function recoveredDiaryText(draft: DiaryDraft, stored: string): string | undefined {
  if (draft.text === stored) {
    return undefined;
  }
  if (stored === "" || draft.known.indexOf(diaryTextHash(stored)) >= 0) {
    return draft.text;
  }
  if (stored.includes(draft.text.trim())) {
    return undefined;
  }
  return draft.text.includes(stored.trim()) ? draft.text : stored + "\n\n" + draft.text;
}

export function diaryTextHash(text: string): string {
  return sha256(text);
}
