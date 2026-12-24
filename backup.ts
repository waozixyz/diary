import { parseJson } from "ziran";
import { copyObject, isObject } from "ziran/json/json";
import { decodeUtf8, encodeUtf8 } from "ziran/text/utf8";
import { parseRfc3339 } from "ziran/time/rfc3339";
import { formatUtc } from "ziran/time/utc";
import {
  commonDocument,
  dayName,
  dayVersion,
  diaryFileDate,
  diaryFileKey,
  diaryFilePrefix,
  knowsVersion,
  originsOf,
  writeDiaryDay,
  writtenApart
} from "./changes";
import type { PhotoDownload } from "./attachments";
import type { DayVersion, DiaryFile } from "./changes";
import { embedAt, sliceBytes } from "./embeds";
import { diaryEntryMarkdown } from "./gallery";
import { diaryInk, validDiaryInk } from "./handwriting";
import type { DiaryInk } from "./handwriting";
import { knownPhotoType, photoHash } from "./library";
import { mergeDiaryInk, mergeDiaryText } from "./merge";
import { diaryDay, diaryDayEntry } from "./records";

// Everything Diary puts into a backup and takes out of one. Breeze packs the files.

export interface DiaryBackupDay {
  date: number;
  /** When it was last written, in milliseconds since 1970. */
  updated: number;
  /** Markdown with its photos, as the editor shows it. */
  text: string;
  handwriting: DiaryInk[];
  /** This version and those it was written from, the newest first. They only help to
      see what is newer; no journal takes them over. */
  versions: string[];
}

export interface DiaryBackupPicture {
  /** The SHA-256 of the file. */
  hash: string;
  size: number;
  type: string;
}

export interface DiaryBackupPhoto extends DiaryBackupPicture {
  small?: DiaryBackupPicture;
  /** Entries of older versions show it under these names. */
  names: string[];
  /** Everything else its record holds, such as when it was taken. */
  details: Record<string, unknown>;
  /** Its bytes in a database of an older version, instead of a file. */
  parts?: PhotoDownload["replica"];
}

export interface DiaryBackup {
  days: DiaryBackupDay[];
  photos: DiaryBackupPhoto[];
}

const extensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif"
};

export function photoFile(photo: DiaryBackupPicture): string {
  return "photos/" + photo.hash + "." + extensions[photo.type];
}

export function smallPhotoFile(photo: DiaryBackupPicture): string {
  return "photos/small/" + photo.hash + "." + extensions[photo.type];
}

/** The type of a picture by its first bytes, or "". */
export function pictureType(bytes: number[]): string {
  const start = bytes.map((byte) => String.fromCharCode(byte)).join("");
  if (start.startsWith("\xff\xd8\xff")) {
    return "image/jpeg";
  }
  if (start.startsWith("\x89PNG")) {
    return "image/png";
  }
  if (start.startsWith("GIF8")) {
    return "image/gif";
  }
  if (start.startsWith("RIFF") && start.slice(8, 12) === "WEBP") {
    return "image/webp";
  }
  return start.slice(4, 8) === "ftyp" && start.slice(8, 11) === "avi"
    ? "image/avif"
    : "";
}

const ownFields = [
  "file",
  "hash",
  "size",
  "type",
  "small",
  "names",
  "preview",
  "blobs",
  "blob",
  "key",
  "photo",
  "count",
  "trashed",
  "trashed_from"
];

/** What a photo's record says besides its files and where the account keeps them. */
export function photoDetails(record: Record<string, unknown>): Record<string, unknown> {
  const details = copyObject(record);
  for (const name of ownFields) {
    delete details[name];
  }
  return details;
}

/** The text with other places for its photos, where PLACE gives one. */
export function movedPhotos(
  text: string,
  place: (destination: string) => string | undefined
): string {
  if (!text.includes("](")) {
    return text;
  }
  return text
    .split("\n")
    .map((line) => {
      if (!line.includes("![")) {
        return line;
      }
      const bytes = encodeUtf8(line);
      let result = "",
        copied = 0;
      for (let i = 0; i < bytes.length; i++) {
        const embed = embedAt(bytes, i);
        if (!embed.valid) {
          continue;
        }
        const target = decodeUtf8(
          sliceBytes(bytes, embed.targetStart, embed.targetEnd)
        );
        const moved =
          target === undefined
            ? undefined
            : place(embed.library ? target : "diary:" + target);
        if (moved !== undefined) {
          result +=
            (decodeUtf8(sliceBytes(bytes, copied, embed.destinationStart)) ?? "") +
            moved;
          copied = embed.targetEnd;
        }
        i = embed.end - 1;
      }
      return copied === 0
        ? line
        : result + (decodeUtf8(sliceBytes(bytes, copied, bytes.length)) ?? "");
    })
    .join("\n");
}

/** All days with something in them, the oldest first. */
export function backupDays(
  files: Record<string, string>,
  updated: (key: string) => number
): { days: DiaryBackupDay[]; unreadable: number } {
  const scan = scanBackupDays(files, updated);
  scan.step(0);
  return scan.result;
}

/** Walk an immutable journal snapshot. A zero budget drains it synchronously. */
export function scanBackupDays(
  files: Record<string, string>,
  updated: (key: string) => number,
  seen?: (hash: string) => void
) {
  const keys = Object.keys(files);
  let at = 0;
  const days: DiaryBackupDay[] = [];
  const result = { days, unreadable: 0 };
  function visit(key: string) {
    const date = diaryFileDate(key),
      version = date === 0 ? undefined : dayVersion(files[key]);
    if (date === 0) {
      return;
    }
    const document = diaryDay(files, date);
    const entry = document === undefined ? undefined : diaryDayEntry(document, date);
    if (document === undefined || entry === undefined || version === undefined) {
      result.unreadable++;
      return;
    }
    const text = diaryEntryMarkdown(entry.text, entry.photos),
      handwriting = diaryInk(document);
    if (text !== "" || handwriting.length > 0) {
      seen?.(version.hash);
      days.push({
        date,
        updated: updated(key),
        text,
        handwriting,
        versions: originsOf([version])
      });
    }
  }
  function step(budget: number): boolean {
    const start = Date.now();
    while (at < keys.length) {
      visit(keys[at++]);
      if (budget > 0 && Date.now() - start >= budget) return false;
    }
    days.sort((left, right) => left.date - right.date);
    return true;
  }
  return { step, result };
}

export function writeDiaryBackup(backup: DiaryBackup): string {
  return JSON.stringify({
    version: 1,
    days: backup.days.map((day) => {
      const record: Record<string, unknown> = {
        date: dayName(day.date),
        updated: formatUtc(day.updated),
        text: day.text
      };
      if (day.handwriting.length > 0) {
        record.handwriting = day.handwriting;
      }
      record.versions = day.versions;
      return record;
    }),
    photos: backup.photos.map((photo) => {
      const record: Record<string, unknown> = {
        file: photoFile(photo),
        hash: photo.hash,
        size: photo.size,
        type: photo.type
      };
      if (photo.small !== undefined) {
        const { hash, size, type } = photo.small;
        record.small = { file: smallPhotoFile(photo.small), hash, size, type };
      }
      if (photo.names.length > 0) {
        record.names = photo.names;
      }
      return { ...record, ...photo.details };
    })
  });
}

function readPicture(value: unknown): DiaryBackupPicture | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const { hash, size, type } = value;
  return photoHash(hash) &&
    typeof size === "number" &&
    Math.floor(size) === size &&
    size > 0 &&
    size <= 67108864 &&
    knownPhotoType(type)
    ? { hash, size, type }
    : undefined;
}

function strings(value: unknown): string[] | undefined {
  const result: string[] = [];
  if (value === undefined) {
    return result;
  }
  if (!Array.isArray(value) || value.length > 1024) {
    return undefined;
  }
  for (const item of value as unknown[]) {
    if (typeof item !== "string" || item === "" || item.length > 256) {
      return undefined;
    }
    result.push(item);
  }
  return result;
}

function readDay(value: unknown): DiaryBackupDay | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const date =
    typeof value.date === "string" && value.date.length === 10
      ? diaryFileDate(diaryFilePrefix + value.date + ".json")
      : 0;
  const updated = typeof value.updated === "string" ? parseRfc3339(value.updated) : 0;
  const handwriting = value.handwriting ?? [];
  const versions = strings(value.versions);
  return date !== 0 &&
    updated > 0 &&
    typeof value.text === "string" &&
    validDiaryInk(handwriting) &&
    versions !== undefined
    ? { date, updated, text: value.text, handwriting, versions }
    : undefined;
}

function readPhoto(value: unknown): DiaryBackupPhoto | undefined {
  const picture = readPicture(value);
  if (picture === undefined || !isObject(value)) {
    return undefined;
  }
  const small = value.small === undefined ? undefined : readPicture(value.small);
  const names = strings(value.names);
  const details = photoDetails(value);
  return names === undefined ||
    (value.small !== undefined && small === undefined) ||
    JSON.stringify(details).length > 16384
    ? undefined
    : { ...picture, small, names, details };
}

/** Undefined when anything in it is damaged. */
export function readDiaryBackup(text: string): DiaryBackup | undefined {
  const parsed = parseJson(text),
    value = parsed.value;
  if (
    !parsed.ok ||
    !isObject(value) ||
    value.version !== 1 ||
    !Array.isArray(value.days) ||
    !Array.isArray(value.photos)
  ) {
    return undefined;
  }
  const backup: DiaryBackup = { days: [], photos: [] };
  const seen: Record<string, boolean> = {};
  for (const item of value.days as unknown[]) {
    const day = readDay(item);
    if (day === undefined || seen[String(day.date)]) {
      return undefined;
    }
    seen[String(day.date)] = true;
    backup.days.push(day);
  }
  for (const item of value.photos as unknown[]) {
    const photo = readPhoto(item);
    if (photo === undefined || seen[photo.hash]) {
      return undefined;
    }
    seen[photo.hash] = true;
    backup.photos.push(photo);
  }
  return backup;
}

export interface DayJoin {
  kind: "same" | "added" | "changed" | "deleted";
  /** What to write; empty when the day stays as it is. */
  edits: DiaryFile[];
  /** The day's text afterwards. */
  text: string;
}

function sameInk(left: DiaryInk[], right: DiaryInk[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** A day of a backup onto the journal's. What both hold stays, what was removed here
    since stays away, and a day that was emptied here since comes back only with RESTORE.
    HERE is when its record was last written, or undefined without one. Undefined when
    the day can't be written. */
export function joinBackupDay(
  files: Record<string, string>,
  day: DiaryBackupDay,
  here: number | undefined,
  restore: boolean
): DayJoin | undefined {
  const written = files[diaryFileKey(day.date)];
  const handwriting = day.handwriting.length > 0 ? day.handwriting : undefined;
  const fresh = writeDiaryDay(day.date, "", day.text, handwriting, []);
  // The hash this text has as a new day. A journal that took it over names it.
  const freshVersion =
    fresh === undefined ? undefined : dayVersion(fresh[fresh.length - 1].value);
  if (fresh === undefined || freshVersion === undefined) {
    return undefined;
  }
  if (written === undefined) {
    if (here === undefined || here < day.updated) {
      return { kind: "added", edits: fresh, text: day.text };
    }
    return {
      kind: "deleted",
      edits: restore ? fresh : [],
      text: restore ? day.text : ""
    };
  }
  const version = dayVersion(written),
    document = diaryDay(files, day.date),
    entry = document === undefined ? undefined : diaryDayEntry(document, day.date);
  if (version === undefined || document === undefined || entry === undefined) {
    // It can't be read here, and nobody knows what replacing it would lose.
    return { kind: "same", edits: [], text: "" };
  }
  const text = diaryEntryMarkdown(entry.text, entry.photos),
    ink = diaryInk(document);
  const same: DayJoin = { kind: "same", edits: [], text };
  if (text === day.text && sameInk(ink, day.handwriting)) {
    return same;
  }
  const theirs: DayVersion | undefined =
    day.versions.length === 0
      ? undefined
      : { hash: day.versions[0], origins: day.versions.slice(1) };
  const known =
    knowsVersion(version, freshVersion) ||
    (theirs !== undefined && knowsVersion(version, theirs));
  const origins = originsOf([version, freshVersion]);
  if (text === "" && ink.length === 0) {
    const deleted =
      known ||
      (here !== undefined &&
        here >= day.updated &&
        !(theirs !== undefined && writtenApart(version, theirs)));
    if (deleted && !restore) {
      return { kind: "deleted", edits: [], text };
    }
    const edits = writeDiaryDay(day.date, document, day.text, handwriting, origins);
    return edits === undefined
      ? undefined
      : { kind: deleted ? "deleted" : "added", edits, text: day.text };
  }
  if (known) {
    return same;
  }
  const base =
    theirs === undefined ? undefined : commonDocument(files, day.date, version, theirs);
  const baseEntry = base === undefined ? undefined : diaryDayEntry(base, day.date);
  const later = here === undefined || here < day.updated;
  const joined = mergeDiaryText(
    baseEntry === undefined
      ? undefined
      : diaryEntryMarkdown(baseEntry.text, baseEntry.photos),
    later ? text : day.text,
    later ? day.text : text
  );
  const joinedInk = mergeDiaryInk(
    base === undefined || baseEntry === undefined ? undefined : diaryInk(base),
    later ? ink : day.handwriting,
    later ? day.handwriting : ink
  );
  if (joined === text && sameInk(joinedInk, ink)) {
    return same;
  }
  const edits = writeDiaryDay(
    day.date,
    document,
    joined,
    joinedInk.length > 0 || ink.length > 0 ? joinedInk : undefined,
    origins
  );
  return edits === undefined ? undefined : { kind: "changed", edits, text: joined };
}
