import { parseJson } from "ziran";
import { encodeHex } from "ziran/bytes/hex";
import { sha256 } from "ziran/crypto/sha256";
import { memberText, objectMembers } from "ziran/json/members";
import { concat } from "ziran/text/concat";
import { encodeUtf8 } from "ziran/text/utf8";
import { calendarDate, dayOrdinal } from "ziran/time/calendar";
import { diaryDayEntry, diaryPhotoReferences } from "./records";
import { diaryInk, validDiaryInk } from "./handwriting";
import type { DiaryInk } from "./handwriting";

export const diaryCollection = "private.inbe.v1.cells";
export const diaryFilePrefix = "cell.diary.file.";
export const diaryChunkPrefix = "cell.diary.chunk.";
const dayLimit = 16777216;
const chunkSize = 1024;

export function diaryCellId(id: string): boolean {
  return (
    (id.length > diaryFilePrefix.length &&
      id.slice(0, diaryFilePrefix.length) === diaryFilePrefix) ||
    (id.length > diaryChunkPrefix.length &&
      id.slice(0, diaryChunkPrefix.length) === diaryChunkPrefix)
  );
}

export function dayName(day: number): string {
  if (
    Math.floor(day) !== day ||
    day < 10101 ||
    day > 99991231 ||
    calendarDate(dayOrdinal(day)) !== day
  ) {
    return "";
  }
  const digits = String(100000000 + day).slice(1);
  return digits.slice(0, 4) + "-" + digits.slice(4, 6) + "-" + digits.slice(6);
}

export function diaryFileKey(day: number): string {
  const date = dayName(day);
  return date === "" ? "" : diaryFilePrefix + date + ".json";
}

export interface DiaryFile {
  key: string;
  value: string;
}

// Older readers use this list; the current editor keeps photos in Markdown.
// Regenerate the mirror on a real edit so removed embeds stay removed.
function photoMirror(text: string): { file: string; name: string }[] {
  const references = diaryPhotoReferences(text, []);
  const photos: { file: string; name: string }[] = [];
  for (let index = 0; index < references.length; index++) {
    const photo = references[index];
    if (photo.destination.slice(0, 6) === "diary:") {
      photos.push({ file: photo.destination.slice(6), name: photo.name });
    }
  }
  return photos;
}

// Use the original day format and upload ordering. A replacement manifest is
// published after every content-addressed chunk it names is present.
export function writeDiaryDay(
  day: number,
  previous: string,
  text: string,
  handwriting?: DiaryInk[]
): DiaryFile[] | undefined {
  const date = dayName(day);
  if (date === "" || (handwriting !== undefined && !validDiaryInk(handwriting))) {
    return undefined;
  }
  const photos = photoMirror(text);
  let document = JSON.stringify({ version: 1, date, text, photos });
  if (previous === "" && handwriting !== undefined)
    document = JSON.stringify({ version: 1, date, text, photos, handwriting });
  if (previous !== "") {
    const entry = diaryDayEntry(previous, day);
    if (entry === undefined) {
      return undefined;
    }
    const members = objectMembers(previous);
    if (members === undefined) {
      return undefined;
    }
    const version = parseJson(memberText(members, "version") ?? "").value;
    const savedDate = parseJson(memberText(members, "date") ?? "").value;
    const savedText = parseJson(memberText(members, "text") ?? "").value;
    if (version !== 1 || savedDate !== date || typeof savedText !== "string") {
      return undefined;
    }
    let samePhotos = entry.photos.length === photos.length;
    for (let index = 0; samePhotos && index < photos.length; index++) {
      samePhotos =
        entry.photos[index].destination === "diary:" + photos[index].file &&
        entry.photos[index].name === photos[index].name;
    }
    if (
      savedText === text &&
      samePhotos &&
      (handwriting === undefined ||
        JSON.stringify(diaryInk(previous)) === JSON.stringify(handwriting))
    ) {
      return [];
    }
    const parts = ["{"];
    let replaced: boolean = false;
    let mirrored = false;
    let inkWritten = false;
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      const replace: boolean = !replaced && member.name === "text";
      const mirror: boolean = !mirrored && member.name === "photos";
      const replaceInk: boolean =
        handwriting !== undefined && !inkWritten && member.name === "handwriting";
      if (i > 0) {
        parts.push(",");
      }
      parts.push(
        JSON.stringify(member.name) +
          ":" +
          (replace
            ? JSON.stringify(text)
            : mirror
              ? JSON.stringify(photos)
              : replaceInk
                ? JSON.stringify(handwriting)
                : member.text)
      );
      replaced = replaced || replace;
      mirrored = mirrored || mirror;
      inkWritten = inkWritten || replaceInk;
    }
    if (handwriting !== undefined && !inkWritten)
      parts.push(',"handwriting":' + JSON.stringify(handwriting));
    parts.push("}");
    document = concat(parts);
  }
  const bytes = encodeUtf8(document);
  if (bytes.length < 1 || bytes.length > dayLimit) {
    return undefined;
  }
  const hash = sha256(document),
    files: DiaryFile[] = [];
  for (let start = 0; start < bytes.length; start += chunkSize) {
    const end = Math.min(start + chunkSize, bytes.length),
      chunk: number[] = [];
    for (let at = start; at < end; at++) {
      chunk.push(bytes[at]);
    }
    files.push({
      key: diaryChunkPrefix + hash + "." + start / chunkSize,
      value: encodeHex(chunk)
    });
  }
  const manifest = { hash, count: files.length, size: bytes.length };
  files.push({
    key: diaryFilePrefix + date + ".json",
    value: JSON.stringify(manifest)
  });
  return files;
}
