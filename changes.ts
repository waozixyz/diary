import { parseJson } from "ziran";
import { encodeHex } from "ziran/bytes/hex";
import { sha256 } from "ziran/crypto/sha256";
import { isObject } from "ziran/json/json";
import { memberText, objectMembers } from "ziran/json/members";
import { concat } from "ziran/text/concat";
import { encodeUtf8 } from "ziran/text/utf8";
import { calendarDate, dayOrdinal } from "ziran/time/calendar";
import { diaryDay, diaryDayEntry, diaryPhotoReferences } from "./records";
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

/** The day of a record's key, or 0. */
export function diaryFileDate(key: string): number {
  const name = key.slice(diaryFilePrefix.length);
  const date = Number(name.slice(0, 4) + name.slice(5, 7) + name.slice(8, 10));
  return name.length === 15 && diaryFileKey(date) === key ? date : 0;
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

// The versions a day was written from, by the start of their hashes and the newest
// first. A device sees from them whether a version it receives knows its own, or was
// written at the same time and has to be joined with it. Older apps skip the member
// and write none.
const originLength = 12;
const originLimit = 128;
/** The last origin where earlier ones are not known. */
const earlierOrigins = "?";

export interface DayVersion {
  hash: string;
  origins: string[] | undefined;
}

export function dayVersion(manifest: string | undefined): DayVersion | undefined {
  const parsed = parseJson(manifest ?? "");
  if (!parsed.ok || !isObject(parsed.value) || typeof parsed.value.hash !== "string") {
    return undefined;
  }
  const listed = parsed.value.origins;
  let origins: string[] | undefined;
  if (Array.isArray(listed)) {
    origins = [];
    for (const item of listed as unknown[]) {
      if (typeof item === "string") {
        origins.push(item);
      }
    }
  }
  return { hash: parsed.value.hash, origins };
}

export function knowsVersion(version: DayVersion, other: DayVersion): boolean {
  return (version.origins ?? []).includes(other.hash.slice(0, originLength));
}

function knowsAllOrigins(version: DayVersion): boolean {
  return version.origins !== undefined && !version.origins.includes(earlierOrigins);
}

/** Whether VERSION, which doesn't list OTHER, was surely written without it. */
export function writtenApart(version: DayVersion, other: DayVersion): boolean {
  if (knowsAllOrigins(version)) {
    return true;
  }
  // The lists have no holes: one that reaches further back would hold OTHER too.
  for (const origin of other.origins ?? []) {
    if (origin !== earlierOrigins && (version.origins ?? []).includes(origin)) {
      return true;
    }
  }
  return false;
}

/** The origins of a version written from all of these. */
export function originsOf(versions: DayVersion[]): string[] {
  const lists = versions.map((version) =>
    [version.hash.slice(0, originLength)].concat(version.origins ?? [])
  );
  let complete = true,
    longest = 0;
  for (let i = 0; i < versions.length; i++) {
    complete = complete && knowsAllOrigins(versions[i]);
    longest = Math.max(longest, lists[i].length);
  }
  const result: string[] = [];
  for (let at = 0; at < longest; at++) {
    for (const list of lists) {
      if (
        at >= list.length ||
        list[at] === earlierOrigins ||
        result.includes(list[at])
      ) {
        continue;
      }
      if (result.length === originLimit) {
        complete = false;
      } else {
        result.push(list[at]);
      }
    }
  }
  if (!complete) {
    result.push(earlierOrigins);
  }
  return result;
}

/** The document VERSION was written from, if it is still here. */
export function previousDocument(
  files: Record<string, string>,
  day: number,
  version: DayVersion
): string | undefined {
  const origin = version.origins?.[0];
  if (origin === undefined || origin === earlierOrigins) {
    return undefined;
  }
  const previous: DayVersion = { hash: origin, origins: undefined };
  return commonDocument(files, day, previous, previous);
}

/** The newest version both were written from whose document is still here. */
export function commonDocument(
  files: Record<string, string>,
  day: number,
  first: DayVersion,
  second: DayVersion
): string | undefined {
  const known = [second.hash.slice(0, originLength)].concat(second.origins ?? []);
  for (const origin of [first.hash.slice(0, originLength)].concat(
    first.origins ?? []
  )) {
    if (origin === earlierOrigins || !known.includes(origin)) {
      continue;
    }
    for (const key of Object.keys(files)) {
      if (!key.startsWith(diaryChunkPrefix + origin) || !key.endsWith(".0")) {
        continue;
      }
      const chunks = key.slice(0, key.length - 1),
        found: Record<string, string> = {};
      let count = 0,
        size = 0;
      for (let part = files[key]; part !== undefined; part = files[chunks + count]) {
        found[chunks + count] = part;
        size += part.length / 2;
        count++;
      }
      const hash = chunks.slice(diaryChunkPrefix.length, chunks.length - 1);
      found[diaryFileKey(day)] = JSON.stringify({ hash, count, size });
      const document = diaryDay(found, day);
      if (document !== undefined) {
        return document;
      }
    }
  }
  return undefined;
}

// Use the original day format and upload ordering. A replacement manifest is
// published after every content-addressed chunk it names is present.
export function writeDiaryDay(
  day: number,
  previous: string,
  text: string,
  handwriting?: DiaryInk[],
  origins?: string[]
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
  files.push({
    key: diaryFilePrefix + date + ".json",
    value: JSON.stringify({ hash, count: files.length, size: bytes.length, origins })
  });
  return files;
}
