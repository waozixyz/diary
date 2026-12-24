import { downloadPageLimit } from "waozi/entity/inbe-wire";
import { parseJson } from "ziran";
import { decodeHex } from "ziran/bytes/hex";
import { copyObject, isObject } from "ziran/json/json";
import { accountDocuments } from "ziran/storage/accounts";
import type { AccountScope } from "ziran/storage/accounts";
import type {
  DocumentStorage,
  DocumentVersion,
  DocumentWrite
} from "ziran/storage/documents";
import { createInbox } from "ziran/sync/inbox";
import type { Page, RemoteWrite } from "ziran/sync/inbox";
import { acknowledge, emptyOutbox, enqueue, validOutbox } from "ziran/sync/outbox";
import type { Outbox, Write } from "ziran/sync/outbox";
import { byteLength, encodeUtf8 } from "ziran/text/utf8";
import { now } from "ziran/time/time";
import { formatUtc } from "ziran/time/utc";
import { resolvePhotoDownload } from "./attachments";
import type { NewPhoto } from "./adding";
import { photoFileName, photoFiles } from "./photo-files";
import type { PhotoFiles } from "./photo-files";
import type { PhotoDownload } from "./attachments";
import type { PhotoAccess } from "./photo";
import type { PhotoBlob, PhotoPart, PhotoQueue, PhotoTask } from "./uploads";
import type { EncryptedRecord } from "waozi/entity/inbe-record";
import {
  diaryCellId,
  diaryChunkPrefix,
  diaryCollection,
  diaryFileKey,
  diaryFilePrefix,
  commonDocument,
  dayName,
  dayVersion,
  diaryFileDate,
  knowsVersion,
  originsOf,
  previousDocument,
  writtenApart,
  writeDiaryDay
} from "./changes";
import { mergeDiaryInk, mergeDiaryText, writtenWithout } from "./merge";
import { scanBackupDays, joinBackupDay, movedPhotos, photoDetails } from "./backup";
import type { DiaryBackup, DiaryBackupDay, DiaryBackupPhoto } from "./backup";
import type { DiaryFile } from "./changes";
import { diaryFileNameValid } from "./embeds";
import { diaryDayPhotos, diaryEntryMarkdown } from "./gallery";
import type { DiaryGalleryItem } from "./gallery";
import {
  bindPhotoReader,
  legacyPhotoPrefix,
  mediaCollection,
  photoAvailable,
  photoCollection,
  photoHash
} from "./library";
import {
  diaryDay,
  diaryDayEntry,
  scanDiaryDays,
  diaryPhotoLines,
  diaryPhotoReferences
} from "./records";
import { validCursor } from "waozi/entity/inbe-cursor";
import type {
  AccountSyncStore,
  Exchange,
  Request,
  Upload
} from "waozi/entity/inbe-sync";
import type { Status } from "ziran/rpc/reply";
import type { LinkRead } from "ziran/app/links";

export const diaryId = "inbe.diary";
export const diarySource = 2;
const diaryMask = 16777216;
const outboxFile = "pending-v1.json";
const replicaFile = "replica-v1.json";
type WriteStatus = Status | "pending";
import { diaryInk } from "./handwriting";
import { decodeDiaryDraft, diaryDraftFile, encodeDiaryDraft } from "./drafts";
import type { DiaryDraft } from "./drafts";
import type { DiaryInk } from "./handwriting";
export type DiaryWrite = Status | (() => WriteStatus);
export type DiaryImportStatus =
  "pending" | "ok" | "retry" | "unavailable" | "invalid" | "conflict" | "failed";
type Projection = { source: Record<string, Cell>; waiting: boolean };
type PreparedImport = { result: DiaryWrite; plan: DiaryBackupPlan | undefined };
type SavedOutbox = { value: Outbox; expected: DocumentVersion };

/** What a backup would change here. */
interface BackupMerge {
  plan: DiaryBackupPlan;
  /** Days without any record here; they keep their time. */
  fresh: { seconds: number; edits: DiaryFile[] }[];
  edits: DiaryFile[];
  dates: number[];
  /** The newest record that one of the edits replaces. */
  previous: Cell | undefined;
  /** For each photo the first day that shows it. */
  shown: Record<string, number>;
}

export interface DiaryBackupPlan {
  /** Days that are not here yet. */
  added: number;
  /** Days that something is added to. */
  updated: number;
  /** Days that were emptied here since. */
  deleted: number;
  /** Photos its days show that are not here. */
  photos: DiaryBackupPhoto[];
}

/** One restore planned a piece at a time: the merge of a backup against here
    survives across steps, and the import reuses it instead of joining again. */
export interface DiaryBackupPlanner {
  /** A bounded slice of the merge; "done" once the plan is ready, "failed" when a
      day of the backup is invalid or the journal was released. What another save
      published under the merge starts it over. */
  step: () => "working" | "done" | "failed";
  /** What the import would change here; defined only after "done". */
  plan: () => DiaryBackupPlan | undefined;
  /** Returns undefined while preparing the index. Adds all days in one write
      together with the photos already in the folder. A conflict means the plan
      went stale or a photo was neither placed nor left out. */
  import: (
    placed: DiaryBackupPhoto[],
    leftOut: DiaryBackupPhoto[]
  ) => PreparedImport | undefined;
}

export interface DiaryJournal {
  achievementDays: () =>
    { revision: string; days: number[]; photos: number } | undefined;
  store: AccountSyncStore;
  openRecord: (
    value: Record<string, unknown>
  ) => { ok: boolean; record: RemoteWrite | undefined } | undefined;
  sealRecord: (
    row: Upload
  ) => { ok: boolean; record: EncryptedRecord | undefined } | undefined;
  /** Photos of this device on their way to the account. */
  uploads: PhotoQueue;
  read: () => LinkRead;
  day: (date: number) => { status: Status; document: string };
  dayPhotos: (date: number, text: string) => DiaryGalleryItem[];
  photoDownload: (destination: string, preview: boolean) => PhotoDownload | undefined;
  /** The folder for new photos, or undefined where this device cannot keep any. */
  photoRoot: () => string | undefined;
  /** Records photos that were written into that folder; answers with their embeds. */
  addPhotos: (
    date: number,
    items: NewPhoto[]
  ) => { result: DiaryWrite; embeds: string[] };
  removePhoto: (id: string) => DiaryWrite;
  /** Photos Diary moved to the trash of the account. */
  trashedPhotos: () => string[];
  save: (
    date: number,
    base: string,
    text: string,
    handwriting?: DiaryInk[]
  ) => DiaryWrite;
  draft: () => DiaryDraft | undefined;
  writeDraft: (draft: DiaryDraft) => DiaryWrite;
  removeDraft: () => DiaryWrite;
  importRows: (
    key: string,
    changes: RemoteWrite[],
    syncEnabled: boolean
  ) => DiaryImportStatus | (() => DiaryImportStatus);
  /** The files of its photos. */
  photoFiles: PhotoFiles;
  /** What the record of a photo says besides its files. */
  photoDetails: (hash: string) => Record<string, unknown>;
  /** Capture the documents and timestamps of one revision before iterating. */
  scanBackup: (exporting: boolean) => ReturnType<typeof scanBackupDays> | undefined;
  /** Every day with something in it; undefined while the journal can't be read. */
  backupDays: () => { days: DiaryBackupDay[]; unreadable: number } | undefined;
  /** RESTORE also brings back days that were emptied here since. */
  planBackup: (backup: DiaryBackup, restore: boolean) => DiaryBackupPlan | undefined;
  /** Adds all days in one write, together with the photos in PLACED, whose files are
      in the folder. "conflict" when something else was saved in between or the days
      show a photo that is neither placed nor left out. */
  importBackup: (
    backup: DiaryBackup,
    restore: boolean,
    placed: DiaryBackupPhoto[],
    leftOut: DiaryBackupPhoto[]
  ) => { result: DiaryWrite; plan: DiaryBackupPlan | undefined };
  /** Merge days in slices, then commit only if this journal is still current. */
  planBackupJob: (
    backup: DiaryBackup,
    restore: boolean
  ) => DiaryBackupPlanner | undefined;
  importResult: (key: string) => DiaryImportStatus;
  /** Whether a save or a sync still writes to this device. */
  writing: () => boolean;
  reload: () => void;
  release: () => void;
}

/** The open journal and what the app does around it. */
export interface DiaryBackupSource {
  journal: DiaryJournal;
  /** How photos come from the account; undefined without one. */
  access?: PhotoAccess;
  /** Whether this journal is still the open one. */
  current: () => boolean;
  /** Stores what is being typed. True once nothing waits. */
  saved: () => boolean;
  /** Shows what came in. */
  changed: () => void;
}

export function acceptsDiary(collection: string, id: unknown): boolean {
  if (typeof id !== "string") {
    return false;
  }
  if (collection === diaryCollection) {
    return diaryCellId(id);
  }
  if (collection === mediaCollection) {
    return (
      id.slice(0, legacyPhotoPrefix.length) === legacyPhotoPrefix &&
      photoHash(id.slice(legacyPhotoPrefix.length))
    );
  }
  return collection === photoCollection && photoHash(id);
}

export interface Cell {
  row: RemoteWrite;
  value: string;
}

export function cell(row: RemoteWrite): Cell | undefined {
  if (!acceptsDiary(row.collection, row.id)) {
    return undefined;
  }
  if (row.deleted_at !== 0 || row.collection === photoCollection) {
    return { row, value: row.document };
  }
  const parsed = parseJson(row.document);
  if (
    !parsed.ok ||
    !isObject(parsed.value) ||
    parsed.value.key !== row.id ||
    typeof parsed.value.value !== "string" ||
    !parsed.value.value ||
    // Each UTF-16 unit occupies at most three UTF-8 bytes. Ordinary 1 KiB
    // chunks fit without walking the hex payload again during restore.
    (parsed.value.value.length * 3 >= 65536 && byteLength(parsed.value.value) >= 65536)
  ) {
    return undefined;
  }
  return { row, value: parsed.value.value };
}

function indexKey(collection: string, id: string): string {
  return "$" + collection + "\n" + id;
}

function pendingRow(write: Write): RemoteWrite | undefined {
  const parsed = parseJson(write.document);
  if (!parsed.ok || !isObject(parsed.value)) {
    return undefined;
  }
  const value = parsed.value;
  if (
    typeof value.document !== "string" ||
    typeof value.updated_at !== "number" ||
    Math.floor(value.updated_at) !== value.updated_at ||
    !(value.updated_at > 0 && value.updated_at <= 253402300799999)
  ) {
    return undefined;
  }
  const row: RemoteWrite = {
    collection: write.collection,
    id: write.id,
    updated_at: value.updated_at,
    deleted_at: typeof value.deleted_at === "number" ? value.deleted_at : 0,
    document: value.document
  };
  return cell(row) === undefined ? undefined : row;
}

function pendingWrite(row: RemoteWrite): Write {
  return {
    collection: row.collection,
    id: row.id,
    document: JSON.stringify({
      updated_at: row.updated_at,
      deleted_at: row.deleted_at,
      document: row.document
    })
  };
}

export function diaryImportRows(
  values: unknown,
  syncEnabled: boolean
): RemoteWrite[] | undefined {
  if (!Array.isArray(values) || values.length === 0 || values.length > 16) {
    return undefined;
  }
  const result: RemoteWrite[] = [],
    seen: Record<string, boolean> = {};
  for (let i = 0; i < values.length; i++) {
    const value: unknown = values[i],
      item = replicaRow(value);
    if (!isObject(value) || Object.keys(value).length !== 5 || item === undefined) {
      return undefined;
    }
    const row = item.row,
      key = indexKey(row.collection, row.id);
    if (
      (row.collection === photoCollection
        ? syncEnabled || !originalPhoto(row)
        : !validImportId(row.id)) ||
      (syncEnabled && row.id.length > 160) ||
      seen[key] ||
      Math.floor(row.updated_at) !== row.updated_at ||
      !(row.updated_at > 0 && row.updated_at <= 253402300799999) ||
      (row.deleted_at !== 0 &&
        (row.deleted_at !== Math.floor(row.updated_at / 1000) ||
          row.document !== "")) ||
      (row.document.length * 3 > 131056 && byteLength(row.document) > 131056) ||
      (syncEnabled && row.deleted_at === 0 && row.document.charAt(0) !== "{")
    ) {
      return undefined;
    }
    seen[key] = true;
    result.push(row);
  }
  return result;
}

function originalPhoto(row: RemoteWrite): boolean {
  if (row.deleted_at !== 0) {
    return true;
  }
  const parsed = parseJson(row.document),
    photo = parsed.value;
  return (
    parsed.ok &&
    isObject(photo) &&
    photo.hash === row.id &&
    typeof photo.size === "number" &&
    Math.floor(photo.size) === photo.size &&
    photo.size > 0 &&
    photo.size <= 67108864
  );
}

function validImportId(id: string): boolean {
  if (id.slice(0, diaryFilePrefix.length) === diaryFilePrefix) {
    return diaryFileNameValid(encodeUtf8(id.slice(diaryFilePrefix.length)));
  }
  if (id.slice(0, diaryChunkPrefix.length) === diaryChunkPrefix) {
    const suffix = id.slice(diaryChunkPrefix.length);
    const index = suffix.slice(65),
      ordinal = Number(index);
    return (
      photoHash(suffix.slice(0, 64)) &&
      suffix.charAt(64) === "." &&
      index === String(ordinal) &&
      ordinal >= 0 &&
      ordinal < 16384 &&
      Math.floor(ordinal) === ordinal
    );
  }
  return id.slice(0, legacyPhotoPrefix.length) === legacyPhotoPrefix;
}

function replicaRow(value: unknown): Cell | undefined {
  if (
    !isObject(value) ||
    typeof value.collection !== "string" ||
    typeof value.id !== "string" ||
    typeof value.document !== "string" ||
    typeof value.updated_at !== "number" ||
    typeof value.deleted_at !== "number"
  ) {
    return undefined;
  }
  return cell({
    collection: value.collection,
    id: value.id,
    document: value.document,
    updated_at: value.updated_at,
    deleted_at: value.deleted_at
  });
}

// Marks the photos Diary added. It never throws away a photo of another app.
const photoOrigin = "diary";
const trashSeconds = 30 * 86400;

/** The part of an embed before the photo's file name. */
function photoFolder(date: number): string {
  return "photos/" + dayName(date).split("-").join("/") + "/";
}

function photoEnding(type: string): string {
  return type === "image/png" || type === "image/gif" || type === "image/webp"
    ? "." + type.slice(6)
    : ".jpg";
}

function sealedName(hash: string): string {
  return hash + ".sealed";
}

export function diaryAccount(
  storage: DocumentStorage,
  scope: AccountScope,
  privateKey?: string,
  canApply?: () => boolean,
  pictures?: PhotoFiles
): DiaryJournal {
  const scoped = accountDocuments(storage, scope);
  const local = privateKey === undefined;
  const secret = privateKey === undefined ? undefined : decodeHex(privateKey),
    photos = secret === undefined ? undefined : bindPhotoReader(scope.owner, secret);
  if (secret !== undefined) {
    for (let i = 0; i < secret.length; i++) {
      secret[i] = 0;
    }
  }
  const kept = pictures ?? photoFiles(scope.owner, scope.node);
  let generation = 0,
    server = 0,
    released = false;
  let running: (() => WriteStatus) | undefined;
  let replicaText: string | undefined;
  let projectedOutbox: string | undefined;
  let storageFailed = false;
  let sealedChecked = false;
  let rows: Record<string, Cell> = {},
    visibleRows: Record<string, Cell> = {},
    files: Record<string, string> = {};
  let qualified: number[] = [];
  let photosCount = 0;
  let photosWaiting = false;
  /** The server keeps only the newer row, so an upload can replace a day of another
      device that this one has not seen. Look first; the upload follows at once. */
  let looked = 0;
  /** Versions of days written since the start that no upload has taken along. */
  const unseen: Record<string, boolean> = {};
  /** Photos of an entry that another device moved to the trash. */
  let trashedInUse: string[] = [];
  /** Photos the account has lost for good; they are not asked for again. */
  const lostPhotos: Record<string, boolean> = {};
  let gallery:
    { date: number; markdown: string; items: DiaryGalleryItem[] } | undefined;

  function loadPending(): SavedOutbox | undefined {
    const loaded = scoped.read(outboxFile);
    if (!loaded.ok) {
      return undefined;
    }
    if (loaded.missing) {
      return { value: emptyOutbox(), expected: { missing: true } };
    }
    const parsed = parseJson(loaded.text);
    return parsed.ok && validOutbox(parsed.value)
      ? { value: parsed.value, expected: { text: loaded.text } }
      : undefined;
  }

  function project(
    source: Record<string, Cell>,
    pending: Outbox
  ): Projection | undefined {
    const projected = copyObject(source) as Record<string, Cell>;
    const retained = pending.retained;
    let waiting = isObject(pending.unused) && Object.keys(pending.unused).length > 0;
    if (isObject(retained)) {
      const keys = Object.keys(retained);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i],
          item = replicaRow(retained[key]),
          existing = projected[key];
        if (item === undefined) {
          return undefined;
        }
        const photo = item.row.collection === photoCollection;
        waiting =
          waiting || (photo && !item.row.document.includes('"trashed":true'));
        // A photo added here stays, even if another device threw it away later.
        if (
          existing === undefined ||
          existing.row.updated_at < item.row.updated_at ||
          (photo && !photoAvailable(item.row.id, existing.row, undefined))
        ) {
          projected[key] = item;
        }
      }
    }
    for (let i = 0; i < pending.writes.length; i++) {
      const write = pending.writes[i],
        row = pendingRow(write);
      const item = row === undefined ? undefined : cell(row);
      if (item === undefined) {
        return undefined;
      }
      const key = indexKey(write.collection, write.id),
        existing = projected[key];
      if (existing === undefined || existing.row.updated_at < item.row.updated_at) {
        projected[key] = item;
      }
    }
    return { source: projected, waiting };
  }

  function dayFiles(source: Record<string, Cell>): Record<string, string> {
    const keys = Object.keys(source),
      documents: Record<string, string> = {};
    for (let i = 0; i < keys.length; i++) {
      const item = source[keys[i]];
      if (item.row.collection === diaryCollection && item.row.deleted_at === 0) {
        documents[item.row.id] = item.value;
      }
    }
    return documents;
  }

  /** Whether a day shows the photo. A day that can't be read might. */
  function dayShowing(id: string): boolean {
    for (const key of Object.keys(files)) {
      const name = key.slice(diaryFilePrefix.length);
      if (
        key.slice(0, diaryFilePrefix.length) !== diaryFilePrefix ||
        name.length !== 15 ||
        name.slice(10) !== ".json"
      ) {
        continue;
      }
      const date = Number(name.slice(0, 4) + name.slice(5, 7) + name.slice(8, 10));
      const day = readDay(files, date);
      if (day.status === "failed" || day.document.includes(id)) {
        return true;
      }
    }
    return false;
  }

  // Another device threw a photo away while an entry here shows it again.
  function trashedPhotosInUse(): string[] {
    const result: string[] = [];
    for (const key of Object.keys(visibleRows)) {
      const row = visibleRows[key].row;
      if (
        row.collection === photoCollection &&
        !lostPhotos[row.id] &&
        row.document.includes('"trashed_from"') &&
        rowPhoto(row)?.trashed === true &&
        dayShowing(row.id)
      ) {
        result.push(row.id);
      }
    }
    return result;
  }

  function indexDays(source: Record<string, Cell>) {
    const documents = dayFiles(source);
    const photoDays: number[] = [];
    const scan = scanDiaryDays(
      documents,
      (hash) => {
        const entity = source[indexKey(photoCollection, hash)];
        const legacy = source[indexKey(mediaCollection, legacyPhotoPrefix + hash)];
        return photoAvailable(
          hash,
          entity === undefined ? undefined : entity.row,
          legacy === undefined || legacy.row.deleted_at !== 0 ? undefined : legacy.value
        );
      },
      photoDays
    );
    return { documents, photoDays, scan };
  }

  function publish(projection: Projection, prepared?: ReturnType<typeof indexDays>) {
    const index = prepared ?? indexDays(projection.source);
    if (!prepared) index.scan.step(0);
    qualified = index.scan.days;
    photosCount = index.photoDays.length;
    files = index.documents;
    visibleRows = projection.source;
    trashedInUse = local ? [] : trashedPhotosInUse();
    photosWaiting = projection.waiting || trashedInUse.length > 0;
    gallery = undefined;
    generation++;
  }

  function restore(pending = loadPending()): boolean {
    const replica = scoped.read(replicaFile);
    if (!replica.ok || pending === undefined) {
      return false;
    }
    const text = replica.missing ? undefined : replica.text;
    const outbox = pending.expected.text;
    let restored = rows;
    let version = server;
    if (text !== replicaText) {
      restored = {};
      version = 0;
      if (text !== undefined) {
        const parsed = parseJson(text);
        const snapshot = parsed.value;
        if (
          !parsed.ok ||
          !isObject(snapshot) ||
          typeof snapshot.cursor !== "number" ||
          Math.floor(snapshot.cursor) !== snapshot.cursor ||
          snapshot.cursor < 0 ||
          snapshot.cursor > 9007199254740991 ||
          !Array.isArray(snapshot.rows)
        ) {
          return false;
        }
        version = snapshot.cursor;
        for (let i = 0; i < snapshot.rows.length; i++) {
          const record = replicaRow(snapshot.rows[i]);
          if (record === undefined) {
            return false;
          }
          restored[indexKey(record.row.collection, record.row.id)] = record;
        }
      }
    }
    // A missing replica is a new local journal. Only a failed read blocks edits.
    if (generation === 0 || text !== replicaText || outbox !== projectedOutbox) {
      const documents = project(restored, pending.value);
      if (documents === undefined) {
        return false;
      }
      publish(documents);
      rows = restored;
      server = version;
      replicaText = text;
      projectedOutbox = outbox;
    }
    return true;
  }

  function openRecord(
    value: Record<string, unknown>
  ): { ok: boolean; record: RemoteWrite | undefined } | undefined {
    if (value.collection !== photoCollection) {
      return undefined;
    }
    const record = photos === undefined ? undefined : photos.open(value);
    return { ok: record !== undefined, record };
  }

  function sealRecord(
    row: Upload
  ): { ok: boolean; record: EncryptedRecord | undefined } | undefined {
    return photos?.seal(row);
  }

  function read(): LinkRead {
    if (storageFailed) {
      return { status: "failed" };
    }
    if (released) {
      return { status: "unavailable" };
    }
    return {
      status: "ok",
      data: {
        revision: "diary-" + generation,
        targets: [
          {
            source: diarySource,
            id: diaryId,
            activity: 0,
            mask: diaryMask,
            view: "open",
            exclusive: true,
            icon: 26,
            name: "",
            name_key: "habit_link_diary"
          }
        ],
        days: qualified.map((day) => ({
          source: diarySource,
          id: diaryId,
          activity: 0,
          local_date: day,
          started_at: 0,
          updated_at: 0,
          mood: 0,
          rounds: [],
          details: {
            version: 0,
            duration_seconds: 0,
            repetitions: 0,
            start_seconds: 0,
            end_seconds: 0,
            cycles: 0,
            item: "",
            title: ""
          }
        }))
      }
    };
  }

  function readDay(
    documents: Record<string, string>,
    date: number
  ): { status: Status; document: string } {
    const key = diaryFileKey(date);
    if (key === "") {
      return { status: "invalid", document: "" };
    }
    const value = diaryDay(documents, date);
    if (value === undefined) {
      return {
        status: documents[key] === undefined ? "missing" : "failed",
        document: ""
      };
    }
    return { status: "ok", document: value };
  }

  function day(date: number): { status: Status; document: string } {
    if (storageFailed || released) {
      return { status: storageFailed ? "failed" : "unavailable", document: "" };
    }
    return readDay(files, date);
  }

  // A photo added on this device is shown from its file, before and after its upload.
  function keptPhoto(
    destination: string,
    preview: boolean,
    row: RemoteWrite | undefined
  ): PhotoDownload | undefined {
    const hash = destination.slice(18, 82);
    const photo = rowPhoto(row);
    if (
      photo === undefined ||
      (photo.trashed_from !== photoOrigin && !photoAvailable(hash, row, undefined))
    ) {
      return undefined;
    }
    const content = preview && isObject(photo.preview) ? photo.preview : photo;
    if (
      !photoHash(content.hash) ||
      typeof content.size !== "number" ||
      typeof content.type !== "string"
    ) {
      return undefined;
    }
    const file = kept.path(content.hash, content.size);
    return file === undefined
      ? undefined
      : {
          hash: content.hash,
          type: content.type,
          size: content.size,
          app: "entity",
          chunks: [],
          file
        };
  }

  /** The addresses of every photo that is not deleted or in the trash. */
  function sealedAddresses(): Record<string, boolean> {
    const result: Record<string, boolean> = {};
    for (const key of Object.keys(visibleRows)) {
      const row = visibleRows[key].row;
      const text =
        row.collection === photoCollection ? row.document : visibleRows[key].value;
      if (
        row.deleted_at !== 0 ||
        text.includes('"trashed":true') ||
        !(text.includes('"address"') || text.includes('"blob"'))
      ) {
        continue;
      }
      for (const word of text.split('"')) {
        if (word.length === 64 && photoHash(word)) {
          result[word] = true;
        }
      }
    }
    return result;
  }

  function photoDownload(
    destination: string,
    preview: boolean
  ): PhotoDownload | undefined {
    if (released) {
      return undefined;
    }
    const records = {
      files,
      entity: (hash: string) => {
        const item = visibleRows[indexKey(photoCollection, hash)];
        return item === undefined ? undefined : item.row;
      },
      legacy: (hash: string) => {
        const item = visibleRows[indexKey(mediaCollection, legacyPhotoPrefix + hash)];
        return item === undefined || item.row.deleted_at !== 0 ? undefined : item.value;
      }
    };
    if (destination.slice(0, 7) === "photos/") {
      const file = keptPhoto(
        destination,
        preview,
        records.entity(destination.slice(18, 82))
      );
      if (file !== undefined) {
        return file;
      }
    }
    if (photos !== undefined) {
      const plan = photos.download(destination, preview, records);
      if (plan !== undefined && plan.chunks.length > 0) {
        if (!sealedChecked) {
          sealedChecked = true;
          kept.keepSealed(sealedAddresses);
        }
        plan.sealed = kept.sealed(plan.small === true);
      }
      return plan;
    }
    const plan = resolvePhotoDownload(destination, preview, records, []);
    return plan !== undefined && plan.replica !== undefined ? plan : undefined;
  }

  function dayPhotos(date: number, text: string): DiaryGalleryItem[] {
    if (released) {
      return [];
    }
    // The toolbar asks on every input and selection. Ordinary prose cannot
    // change the gallery. Only embeds and a newly published journal can.
    const markdown = diaryPhotoLines(text);
    if (
      gallery !== undefined &&
      gallery.date === date &&
      gallery.markdown === markdown
    ) {
      return gallery.items;
    }
    const media: RemoteWrite[] = [];
    const keys = Object.keys(visibleRows);
    for (let i = 0; i < keys.length; i++) {
      const row = visibleRows[keys[i]].row;
      if (row.collection === photoCollection || row.collection === mediaCollection) {
        media.push(row);
      }
    }
    const document = diaryDay(files, date);
    const entry = document === undefined ? undefined : diaryDayEntry(document, date);
    const items = diaryDayPhotos(
      date,
      markdown,
      entry === undefined ? [] : entry.photos,
      media,
      (destination) => photoDownload(destination, false)
    );
    gallery = { date, markdown, items };
    return items;
  }

  /** Whether a write to the outbox or the replica runs. It looks for itself, because a
      sync that is stopped meanwhile doesn't ask for its result any more. */
  function writing(): boolean {
    return running !== undefined && running() === "pending";
  }

  function writeDocument(
    name: string,
    text: string,
    expected: DocumentVersion,
    commit: () => void
  ): DiaryWrite {
    const started = scoped.writeIf(name, text, expected);
    if (started === undefined) {
      return "failed";
    }
    const write = started;
    let status: WriteStatus = "pending";
    function poll(): WriteStatus {
      if (status !== "pending") {
        return status;
      }
      if (write.failed()) {
        status = "failed";
      } else if (write.conflict()) {
        status = "conflict";
      } else if (write.done()) {
        if (!released) {
          commit();
        }
        status = "ok";
      }
      if (status !== "pending") {
        running = undefined;
      }
      return status;
    }
    running = poll;
    const ready = poll();
    if (ready === "pending") {
      return poll;
    }
    return ready as Status;
  }

  // One write at a time: START runs once the current one is finished.
  function afterWriting(start: () => DiaryWrite): DiaryWrite {
    let started: DiaryWrite | undefined;
    return () => {
      let result = started;
      if (result === undefined) {
        if (writing()) {
          return "pending";
        }
        result = start();
        started = result;
      }
      if (typeof result === "string") {
        return result as Status;
      }
      return (result as () => WriteStatus)();
    };
  }

  function addPhotos(
    date: number,
    items: NewPhoto[]
  ): { result: DiaryWrite; embeds: string[] } {
    const day = dayName(date);
    const folder = photoFolder(date);
    return {
      result: writing()
        ? afterWriting(() => recordPhotos(day, items))
        : recordPhotos(day, items),
      embeds: items.map((item) => folder + item.photo.file)
    };
  }

  /** The record of a photo whose files are in the folder. FIRST is what it says besides
      them if the account never had it. */
  function keptPhotoRow(
    content: Record<string, unknown> & { hash: string },
    first: Record<string, unknown>
  ): RemoteWrite {
    const existing = visibleRows[indexKey(photoCollection, content.hash)]?.row;
    // Out of the trash a photo keeps its name, tags and date. Its bytes were
    // dropped there, so it names none until they are uploaded again.
    const record = { ...(rowPhoto(existing) ?? first), ...content } as Record<
      string,
      unknown
    >;
    delete record.trashed;
    delete record.trashed_from;
    delete record.blobs;
    if (content.preview === undefined) {
      delete record.preview;
    }
    return {
      collection: photoCollection,
      id: content.hash,
      updated_at: Math.max(
        now() * 1000,
        existing === undefined ? 0 : existing.updated_at + 1000
      ),
      deleted_at: 0,
      document: JSON.stringify(record)
    };
  }

  // The records stay on this device until their pictures are uploaded.
  function recordPhotos(day: string, items: NewPhoto[]): DiaryWrite {
    if (released) {
      return "unavailable";
    }
    const saved = loadPending();
    storageFailed = saved === undefined || !restore(saved);
    if (storageFailed || saved === undefined || day === "") {
      return "failed";
    }
    const pending = saved.value;
    const retained = isObject(pending.retained) ? copyObject(pending.retained) : {};
    let changed = false;
    for (const { photo, preview } of items) {
      const hash = photo.file.slice(0, 64);
      const index = indexKey(photoCollection, hash);
      const existing = visibleRows[index];
      if (existing !== undefined && photoAvailable(hash, existing.row, undefined)) {
        continue;
      }
      const time = now();
      retained[index] = keptPhotoRow(
        {
          hash,
          size: photo.bytes,
          type: "image/jpeg",
          width: photo.width,
          height: photo.height,
          preview: {
            hash: preview.file.slice(0, 64),
            size: preview.bytes,
            type: "image/jpeg"
          }
        },
        { taken_at: time, added_at: time, day, from: photoOrigin }
      );
      changed = true;
    }
    if (!changed) {
      return "ok";
    }
    const next = enqueue(pending, []);
    if (next === undefined) {
      return "failed";
    }
    next.retained = retained;
    const documents = project(rows, next);
    if (documents === undefined) {
      return "failed";
    }
    const content = JSON.stringify(next);
    return writeDocument(outboxFile, content, saved.expected, () => {
      projectedOutbox = content;
      publish(documents);
    });
  }

  function rowPhoto(row: RemoteWrite | undefined): Record<string, unknown> | undefined {
    const photo =
      row === undefined || row.deleted_at !== 0
        ? undefined
        : parseJson(row.document).value;
    return isObject(photo) ? photo : undefined;
  }

  /** Whether an entry or a draft on this device shows the photo. */
  function photoNamed(id: string, pending: Outbox): boolean {
    if (dayShowing(id)) {
      return true;
    }
    const loaded = scoped.read(diaryDraftFile);
    return (
      !loaded.ok ||
      (!loaded.missing && loaded.text.includes(id)) ||
      JSON.stringify(pending.drafts ?? {}).includes(id)
    );
  }

  /** The addresses of all blobs of a photo; none while it was never uploaded. */
  function photoAddresses(photo: Record<string, unknown>): string[] {
    const result: string[] = [];
    for (const content of [photo, photo.preview]) {
      const chunks = isObject(content) ? content.blobs : undefined;
      if (Array.isArray(chunks)) {
        for (const chunk of chunks as unknown[]) {
          if (isObject(chunk) && photoHash(chunk.address)) {
            result.push(chunk.address);
          }
        }
      }
    }
    return result;
  }

  /** The files of a photo that are on this device: the photo, then its preview. */
  function photoParts(photo: Record<string, unknown>): PhotoPart[] {
    const root = kept.root();
    const parts: PhotoPart[] = [];
    for (const content of [photo, photo.preview]) {
      if (
        root === undefined ||
        !isObject(content) ||
        !photoHash(content.hash) ||
        typeof content.size !== "number"
      ) {
        continue;
      }
      const hash = content.hash;
      const source = kept.path(hash, content.size);
      if (source !== undefined) {
        parts.push({ hash, source, target: root + "/" + sealedName(hash) });
      }
    }
    return parts;
  }

  /** A photo of an old backup may have no small copy. */
  function partCount(photo: Record<string, unknown>): number {
    return isObject(photo.preview) ? 2 : 1;
  }

  /** Deletes the files of photos that have been in Diary's trash for 30 days. */
  function sweepPhotos(pending: Outbox, retained: Record<string, unknown>) {
    const limit = (now() - trashSeconds) * 1000;
    for (const key of Object.keys(visibleRows)) {
      const row = visibleRows[key].row;
      if (
        row.collection !== photoCollection ||
        row.updated_at > limit ||
        !row.document.includes('"trashed_from"')
      ) {
        continue;
      }
      const photo = rowPhoto(row);
      if (photo?.trashed !== true || photoNamed(row.id, pending)) {
        continue;
      }
      for (const part of photoParts(photo)) {
        kept.remove(photoFileName(part.hash));
      }
      delete retained[key];
    }
  }

  function updatedOutbox(
    saved: SavedOutbox,
    changes: Write[],
    fields: Record<string, unknown>
  ): Outbox | undefined {
    const next = enqueue(saved.value, changes);
    if (next === undefined) {
      return undefined;
    }
    for (const key of Object.keys(fields)) {
      next[key] = fields[key];
    }
    return next;
  }

  function changedOutbox(
    saved: SavedOutbox,
    changes: Write[],
    fields: Record<string, unknown>
  ): DiaryWrite {
    const next = updatedOutbox(saved, changes, fields);
    if (!next) return "failed";
    const documents = project(rows, next);
    if (documents === undefined) {
      return "failed";
    }
    const content = JSON.stringify(next);
    return writeDocument(outboxFile, content, saved.expected, () => {
      projectedOutbox = content;
      publish(documents);
    });
  }

  function currentOutbox(): SavedOutbox | undefined {
    const saved = loadPending();
    storageFailed = saved === undefined || !restore(saved);
    return storageFailed ? undefined : saved;
  }

  function trashedPhoto(photo: Record<string, unknown>): Record<string, unknown> {
    return { ...photo, trashed: true, trashed_from: photoOrigin };
  }

  function keptPhotoAgain(photo: Record<string, unknown>): Record<string, unknown> {
    const result = copyObject(photo);
    delete result.trashed;
    delete result.trashed_from;
    return result;
  }

  function photoRow(
    id: string,
    photo: Record<string, unknown>,
    before: RemoteWrite
  ): RemoteWrite {
    return {
      collection: photoCollection,
      id,
      updated_at: Math.max(now() * 1000, before.updated_at + 1000),
      deleted_at: 0,
      document: JSON.stringify(photo)
    };
  }

  /** The entry was saved without this photo. Only a photo that Diary added and no
   * other entry shows goes to the trash; the account's storage follows. */
  function removePhoto(id: string): DiaryWrite {
    if (writing()) {
      return afterWriting(() => removePhoto(id));
    }
    const saved = released ? undefined : currentOutbox();
    if (saved === undefined) {
      return released ? "unavailable" : "failed";
    }
    const row = visibleRows[indexKey(photoCollection, id)]?.row;
    const photo = rowPhoto(row);
    if (
      row === undefined ||
      photo === undefined ||
      photo.from !== photoOrigin ||
      photo.trashed === true ||
      photoNamed(id, saved.value)
    ) {
      return "ok";
    }
    const pending = saved.value;
    const retained = isObject(pending.retained) ? copyObject(pending.retained) : {};
    sweepPhotos(pending, retained);
    if (photoAddresses(photo).length > 0) {
      const unused = isObject(pending.unused) ? copyObject(pending.unused) : {};
      unused[id] = now();
      return changedOutbox(saved, [], { unused, retained });
    }
    retained[indexKey(photoCollection, id)] = photoRow(id, trashedPhoto(photo), row);
    return changedOutbox(saved, [], { retained });
  }

  // Which photos the account already has is only known after the first sync.
  function photoTask(skipped: Record<string, boolean>): PhotoTask | undefined {
    const saved =
      local || released || writing() || replicaText === undefined
        ? undefined
        : loadPending();
    if (saved === undefined) {
      return undefined;
    }
    const pending = saved.value;
    const unused = isObject(pending.unused) ? pending.unused : {};
    for (const id of Object.keys(unused).concat(trashedInUse)) {
      const photo = rowPhoto(visibleRows[indexKey(photoCollection, id)]?.row);
      if (skipped[id] !== true) {
        return {
          kind: photoNamed(id, pending) ? "restore" : "trash",
          id,
          addresses: photo === undefined ? [] : photoAddresses(photo)
        };
      }
    }
    const retained = pending.retained;
    if (!isObject(retained)) {
      return undefined;
    }
    for (const key of Object.keys(retained)) {
      const row = replicaRow(retained[key])?.row;
      const photo = row?.collection === photoCollection ? rowPhoto(row) : undefined;
      if (
        row === undefined ||
        photo === undefined ||
        skipped[row.id] === true ||
        (photo.trashed === true && !photoNamed(row.id, pending))
      ) {
        continue;
      }
      const parts = photoParts(photo);
      if (parts.length === partCount(photo)) {
        return { kind: "store", id: row.id, parts };
      }
    }
    return undefined;
  }

  function photoStored(id: string, blobs: PhotoBlob[]): DiaryWrite {
    if (writing()) {
      return afterWriting(() => photoStored(id, blobs));
    }
    const saved = released ? undefined : currentOutbox();
    if (saved === undefined) {
      return released ? "unavailable" : "failed";
    }
    const pending = saved.value;
    const retained = isObject(pending.retained) ? copyObject(pending.retained) : {};
    const index = indexKey(photoCollection, id);
    const row = replicaRow(retained[index])?.row;
    if (row === undefined) {
      return "ok";
    }
    delete retained[index];
    const changes: Write[] = [];
    const known = rows[index]?.row;
    // Another device may have recorded the same photo meanwhile.
    if (
      known === undefined ||
      known.updated_at < row.updated_at ||
      !photoAvailable(id, known, undefined)
    ) {
      const photo = rowPhoto(row);
      if (photo === undefined || blobs.length !== partCount(photo)) {
        return "failed";
      }
      const stored = keptPhotoAgain(photo);
      stored.blobs = [blobs[0]];
      if (isObject(photo.preview)) {
        stored.preview = { ...photo.preview, blobs: [blobs[1]] };
      }
      row.document = JSON.stringify(stored);
      row.updated_at = Math.max(
        row.updated_at,
        known === undefined ? 0 : known.updated_at + 1000
      );
      changes.push(pendingWrite(row));
    }
    return changedOutbox(saved, changes, { retained });
  }

  // The blobs move first and the record follows, so a device that sees a trashed
  // photo it still shows always restores blobs that are already in the trash.
  function photoMoved(
    id: string,
    kind: "trash" | "restore",
    gone: boolean
  ): DiaryWrite {
    if (writing()) {
      return afterWriting(() => photoMoved(id, kind, gone));
    }
    const saved = released ? undefined : currentOutbox();
    if (saved === undefined) {
      return released ? "unavailable" : "failed";
    }
    const pending = saved.value;
    const unused = isObject(pending.unused) ? copyObject(pending.unused) : {};
    const index = indexKey(photoCollection, id);
    const row = visibleRows[index]?.row;
    const photo = rowPhoto(row);
    if (kind === "trash" && photoNamed(id, pending)) {
      // Used again while the blobs moved. The next task brings them back.
      return "ok";
    }
    delete unused[id];
    if (row === undefined || photo === undefined) {
      return changedOutbox(saved, [], { unused });
    }
    if (kind === "restore" && (gone || photoAddresses(photo).length === 0)) {
      if (photoParts(photo).length !== partCount(photo)) {
        lostPhotos[id] = true;
        return changedOutbox(saved, [], { unused });
      }
      const again = keptPhotoAgain(photo);
      delete again.blobs;
      if (isObject(photo.preview)) {
        const preview = copyObject(photo.preview);
        delete preview.blobs;
        again.preview = preview;
      }
      const retained = isObject(pending.retained) ? copyObject(pending.retained) : {};
      retained[index] = photoRow(id, again, row);
      return changedOutbox(saved, [], { unused, retained });
    }
    const trashed = kind === "trash";
    if (trashed) {
      for (const address of photoAddresses(photo)) {
        kept.sealed(false).remove(address);
        kept.sealed(true).remove(address);
      }
    }
    const changes =
      (photo.trashed === true) === trashed
        ? []
        : [
            pendingWrite(
              photoRow(id, trashed ? trashedPhoto(photo) : keptPhotoAgain(photo), row)
            )
          ];
    return changedOutbox(saved, changes, { unused });
  }

  function save(
    date: number,
    base: string,
    text: string,
    handwriting?: DiaryInk[]
  ): DiaryWrite {
    if (writing()) {
      return afterWriting(() => save(date, base, text, handwriting));
    }
    if (released) {
      return "unavailable";
    }
    const saved = loadPending();
    storageFailed = saved === undefined || !restore(saved);
    if (storageFailed || saved === undefined) {
      return "failed";
    }
    const pending = saved.value;
    const before = readDay(files, date);
    if (before.status !== "ok" && before.status !== "missing") {
      return before.status;
    }
    if (before.document !== base) {
      return "conflict";
    }
    if (before.status === "missing" && text === "" && handwriting === undefined) {
      return "ok";
    }
    const version = dayVersion(files[diaryFileKey(date)]);
    // Nobody else saw a version that was never on its way.
    const origins =
      version === undefined
        ? []
        : unseen[version.hash] && version.origins !== undefined
          ? version.origins
          : originsOf([version]);
    const edits = writeDiaryDay(date, before.document, text, handwriting, origins);
    if (edits === undefined) {
      return "invalid";
    }
    if (edits.length === 0) {
      return "ok";
    }
    const previous = visibleRows[indexKey(diaryCollection, diaryFileKey(date))];
    const next = queueDay(pending, edits, previous);
    if (next !== undefined && !local && replicaText === undefined) {
      // Import batches have their own conflict policy. Only reconcile days
      // actually authored here before this account's first download.
      const drafts = isObject(pending.drafts) ? copyObject(pending.drafts) : {};
      drafts[diaryFileKey(date)] = date;
      next.drafts = drafts;
    }
    const documents = next === undefined ? undefined : project(rows, next);
    if (next === undefined || documents === undefined) {
      return "failed";
    }
    const content = JSON.stringify(next);
    return writeDocument(outboxFile, content, saved.expected, () => {
      projectedOutbox = content;
      publish(documents);
      const written = dayVersion(files[diaryFileKey(date)]);
      if (written !== undefined) {
        unseen[written.hash] = true;
      }
    });
  }

  /** The second for a new version, later than PREVIOUS and all that waits. */
  function nextSecond(pending: Outbox, previous: Cell | undefined): number | undefined {
    let updated = Math.max(
      now(),
      previous === undefined ? 1 : Math.floor(previous.row.updated_at / 1000) + 1
    );
    for (let i = 0; i < pending.writes.length; i++) {
      const queued = pendingRow(pending.writes[i]);
      if (queued === undefined) {
        return undefined;
      }
      updated = Math.max(updated, Math.floor(queued.updated_at / 1000) + 1);
    }
    return updated > 253402300799 ? undefined : updated;
  }

  function queueDay(
    pending: Outbox,
    edits: DiaryFile[],
    previous: Cell | undefined
  ): Outbox | undefined {
    const updated = nextSecond(pending, previous);
    return updated === undefined
      ? undefined
      : enqueue(pending, dayWrites(pending, edits, updated));
  }

  function dayWrites(pending: Outbox, edits: DiaryFile[], updated: number): Write[] {
    const writes: Write[] = [],
      updatedAt = formatUtc(updated * 1000);
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i];
      const retained = pending.retained;
      if (
        edit.key.slice(0, diaryChunkPrefix.length) !== diaryChunkPrefix ||
        files[edit.key] !== edit.value ||
        (!local &&
          isObject(retained) &&
          retained[indexKey(diaryCollection, edit.key)] !== undefined)
      ) {
        writes.push({
          collection: diaryCollection,
          id: edit.key,
          document: JSON.stringify({
            updated_at: updated * 1000,
            document: JSON.stringify({
              key: edit.key,
              value: edit.value,
              updated_at: updatedAt
            })
          })
        });
      }
    }
    return writes;
  }

  /** What a backup would change here, one day at a time. */
  function newBackupMerge(): BackupMerge {
    return {
      plan: { added: 0, updated: 0, deleted: 0, photos: [] },
      fresh: [],
      edits: [],
      dates: [],
      previous: undefined,
      shown: {}
    };
  }

  /** The photos of the backup, by hash and by each of their day names. */
  function backupKnown(photos: DiaryBackupPhoto[]): Record<string, DiaryBackupPhoto> {
    const known: Record<string, DiaryBackupPhoto> = {};
    for (const photo of photos) {
      known[photo.hash] = photo;
      for (const name of photo.names) {
        known["diary:" + name] = photo;
      }
    }
    return known;
  }

  /** Folds one day of the backup into MERGE; false when the day is damaged. */
  function mergeBackupDay(
    merge: BackupMerge,
    known: Record<string, DiaryBackupPhoto>,
    day: DiaryBackupDay,
    restore: boolean
  ): boolean {
    const key = diaryFileKey(day.date),
      here = visibleRows[indexKey(diaryCollection, key)];
    // The files behind the names of older versions stay with the journal that has
    // them. Everywhere else the photo comes in like a new one.
    const text = movedPhotos(day.text, (destination) => {
      const photo = destination.startsWith("diary:") ? known[destination] : undefined;
      if (photo === undefined) {
        return undefined;
      }
      const named = parseJson(files[diaryFilePrefix + destination.slice(6)] ?? "");
      return isObject(named.value) && named.value.hash === photo.hash
        ? undefined
        : photoFolder(day.date) + photo.hash + photoEnding(photo.type);
    });
    const join = joinBackupDay(
      files,
      { ...day, text },
      here === undefined ? undefined : here.row.updated_at,
      restore
    );
    if (join === undefined) {
      return false;
    }
    merge.plan.added += join.kind === "added" ? 1 : 0;
    merge.plan.updated += join.kind === "changed" ? 1 : 0;
    merge.plan.deleted += join.kind === "deleted" ? 1 : 0;
    if (join.edits.length > 0) {
      merge.dates.push(day.date);
      const seconds = Math.floor(day.updated / 1000);
      // Quick saves run a little ahead of the clock. A time far ahead would hold up
      // every later one.
      if (
        seconds <= now() + 86400 &&
        !join.edits.some(
          (edit) => visibleRows[indexKey(diaryCollection, edit.key)] !== undefined
        )
      ) {
        merge.fresh.push({ seconds, edits: join.edits });
      } else {
        for (const edit of join.edits) {
          merge.edits.push(edit);
        }
        const newest = merge.previous;
        if (
          here !== undefined &&
          (newest === undefined || newest.row.updated_at < here.row.updated_at)
        ) {
          merge.previous = here;
        }
      }
    }
    for (const { destination } of diaryPhotoReferences(join.text, [])) {
      const photo = known[destination.slice(18, 82)];
      if (
        destination.startsWith("photos/") &&
        photo !== undefined &&
        merge.shown[photo.hash] === undefined
      ) {
        merge.shown[photo.hash] = day.date;
        if (photoDownload(destination, false) === undefined) {
          merge.plan.photos.push(photo);
        }
      }
    }
    return true;
  }

  function mergeBackup(backup: DiaryBackup, restore: boolean): BackupMerge | undefined {
    const merge = newBackupMerge();
    const known = backupKnown(backup.photos);
    for (const day of backup.days) {
      if (!mergeBackupDay(merge, known, day, restore)) {
        return undefined;
      }
    }
    return merge;
  }

  /** A backup holds these days as well now, so later versions have to name them. */
  function seenInBackup(dates: number[]) {
    for (const date of dates) {
      const version = dayVersion(files[diaryFileKey(date)]);
      if (version !== undefined) {
        delete unseen[version.hash];
      }
    }
  }

  function scanBackup(exporting: boolean) {
    if (released || currentOutbox() === undefined) return undefined;
    const snapshot = visibleRows;
    return scanBackupDays(
      files,
      (key) => snapshot[indexKey(diaryCollection, key)].row.updated_at,
      (hash) => {
        if (exporting) delete unseen[hash];
      }
    );
  }

  function exportDays(): ReturnType<DiaryJournal["backupDays"]> {
    const scan = scanBackup(true);
    scan?.step(0);
    return scan?.result;
  }

  function planBackup(
    backup: DiaryBackup,
    restore: boolean
  ): DiaryBackupPlan | undefined {
    return released || currentOutbox() === undefined
      ? undefined
      : mergeBackup(backup, restore)?.plan;
  }

  function importBackup(
    backup: DiaryBackup,
    restore: boolean,
    placed: DiaryBackupPhoto[],
    leftOut: DiaryBackupPhoto[]
  ): { result: DiaryWrite; plan: DiaryBackupPlan | undefined } {
    if (writing() || released) {
      return { result: released ? "unavailable" : "conflict", plan: undefined };
    }
    const saved = currentOutbox();
    const merge = saved === undefined ? undefined : mergeBackup(backup, restore);
    if (saved === undefined || merge === undefined) {
      return { result: "failed", plan: undefined };
    }
    const advance = prepareImport(saved, merge, backup, placed, leftOut);
    let status = advance();
    while (status === undefined) status = advance();
    return { result: status as DiaryWrite, plan: merge.plan };
  }

  /** Build the next outbox and its linked-day index privately. No write starts
      until the last call, and the complete journal still commits in one CAS. */
  function prepareImport(
    saved: SavedOutbox,
    merge: BackupMerge,
    backup: DiaryBackup,
    placed: DiaryBackupPhoto[],
    leftOut: DiaryBackupPhoto[]
  ): () => DiaryWrite | undefined {
    const { plan, dates } = merge;
    const pending = saved.value;
    const photos = plan.photos.filter((photo) => !leftOut.includes(photo));
    const seconds = nextSecond(pending, merge.previous);
    if (seconds === undefined) {
      return () => "failed";
    }
    if (photos.some((photo) => !placed.includes(photo))) {
      return () => "conflict";
    }
    if (dates.length === 0 && photos.length === 0) {
      seenInBackup(backup.days.map((day) => day.date));
      return () => "ok";
    }
    const retained = isObject(pending.retained) ? copyObject(pending.retained) : {};
    for (const photo of photos) {
      const { hash, size, type, small, details } = photo;
      const content: Record<string, unknown> & { hash: string } = { hash, size, type };
      if (small !== undefined) {
        content.preview = { hash: small.hash, size: small.size, type: small.type };
      }
      let row = keptPhotoRow(content, details);
      if (!photoAvailable(hash, row, undefined)) {
        // Older versions didn't say when it was taken.
        const day = dayName(merge.shown[hash]);
        row = keptPhotoRow(content, { ...details, day });
      }
      retained[indexKey(photoCollection, hash)] = row;
    }
    const writes = dayWrites(pending, merge.edits, seconds);
    for (const day of merge.fresh) {
      for (const write of dayWrites(pending, day.edits, day.seconds)) {
        writes.push(write);
      }
    }
    const fields: Record<string, unknown> = { retained };
    if (!local && replicaText === undefined) {
      // As for days written here before the account's first download.
      const drafts = isObject(pending.drafts) ? copyObject(pending.drafts) : {};
      for (const date of dates) {
        drafts[diaryFileKey(date)] = date;
      }
      fields.drafts = drafts;
    }
    const next = updatedOutbox(saved, writes, fields);
    if (!next) return () => "failed";
    let projection: Projection | undefined;
    let index: ReturnType<typeof indexDays> | undefined;
    return () => {
      if (!projection || !index) {
        projection = project(rows, next);
        if (!projection) return "failed";
        index = indexDays(projection.source);
        return undefined;
      }
      if (!index.scan.step(10)) return undefined;
      const ready = projection;
      const prepared = index;
      const content = JSON.stringify(next);
      seenInBackup(backup.days.map((day) => day.date));
      return writeDocument(outboxFile, content, saved.expected, () => {
        projectedOutbox = content;
        publish(ready, prepared);
      });
    };
  }

  // A save or sync between slices invalidates all decisions about the old journal.
  function planBackupJob(
    backup: DiaryBackup,
    restore: boolean
  ): DiaryBackupPlanner | undefined {
    if (released || currentOutbox() === undefined) {
      return undefined;
    }
    const sliceMs = 10;
    let merge = newBackupMerge();
    let known = backupKnown(backup.photos);
    let at = 0;
    let snapshot = generation;
    let ready = false;
    let preparing: ReturnType<typeof prepareImport> | undefined;

    function restart() {
      merge = newBackupMerge();
      known = backupKnown(backup.photos);
      at = 0;
      snapshot = generation;
      ready = false;
      preparing = undefined;
    }

    function step(): "working" | "done" | "failed" {
      if (released) {
        return "failed";
      }
      if (snapshot !== generation) {
        restart();
      }
      if (ready) {
        return "done";
      }
      const began = Date.now();
      while (at < backup.days.length) {
        if (!mergeBackupDay(merge, known, backup.days[at], restore)) {
          return "failed";
        }
        at++;
        if (Date.now() - began >= sliceMs) {
          break;
        }
      }
      if (at < backup.days.length) {
        return "working";
      }
      ready = true;
      return "done";
    }

    function importPlanned(
      placed: DiaryBackupPhoto[],
      leftOut: DiaryBackupPhoto[]
    ): PreparedImport | undefined {
      if (writing() || released) {
        return { result: released ? "unavailable" : "conflict", plan: undefined };
      }
      if (!preparing) {
        const saved = currentOutbox();
        if (!saved) return { result: "failed", plan: undefined };
        if (ready && snapshot === generation) {
          preparing = prepareImport(saved, merge, backup, placed, leftOut);
          return undefined;
        }
      }
      if (!preparing || !ready || snapshot !== generation) {
        // What was published since the plan has to be merged in again.
        return { result: "conflict", plan: undefined };
      }
      const result = preparing();
      return result === undefined ? undefined : { result, plan: merge.plan };
    }

    return {
      step,
      plan: () => (ready && snapshot === generation ? merge.plan : undefined),
      import: importPlanned
    };
  }

  // A day can change on two devices that don't know of each other. Whatever comes
  // in is joined with the version here before it replaces it, so that both stay.
  // The outbox with the result is stored before the snapshot; after an interruption
  // the result already knows the incoming version and isn't joined a second time.
  function joinDays(
    saved: SavedOutbox,
    changes: RemoteWrite[],
    remote: Record<string, Cell>
  ): DiaryWrite | undefined {
    const drafts = isObject(saved.value.drafts) ? saved.value.drafts : {};
    let pending = saved.value,
      incoming: Record<string, string> | undefined;
    for (const change of changes) {
      const key = change.id,
        date = change.collection === diaryCollection ? diaryFileDate(key) : 0,
        here = date === 0 ? undefined : dayVersion(files[key]);
      if (here === undefined || change.deleted_at !== 0) {
        continue;
      }
      const row = remote[indexKey(diaryCollection, key)],
        shown = visibleRows[indexKey(diaryCollection, key)],
        there = dayVersion(row.value);
      if (there === undefined || there.hash === here.hash || shown === undefined) {
        continue;
      }
      let waiting = false;
      for (const write of pending.writes) {
        waiting = waiting || (write.collection === diaryCollection && write.id === key);
      }
      if (waiting && here.origins === undefined && drafts[key] === undefined) {
        // An import has its own rule for days that exist already.
        continue;
      }
      if (knowsVersion(there, here)) {
        continue;
      }
      // An older app names no origins. If it returns to an earlier state later on,
      // somebody took something out there.
      const newer =
        knowsVersion(here, there) &&
        (there.origins !== undefined || shown.row.updated_at >= row.row.updated_at);
      if (newer && waiting && shown.row.updated_at > row.row.updated_at) {
        continue;
      }
      incoming = incoming ?? dayFiles(remote);
      const mine = readDay(files, date),
        other = readDay(incoming, date),
        mineEntry = diaryDayEntry(mine.document, date),
        otherEntry = diaryDayEntry(other.document, date);
      if (mineEntry === undefined) {
        continue;
      }
      let before: string | undefined;
      if (!newer && !waiting && !writtenApart(there, here)) {
        // Written by an older app. Mostly it had this version; then its own follows.
        before = previousDocument(files, date, here);
        const beforeEntry =
          before === undefined ? undefined : diaryDayEntry(before, date);
        if (
          beforeEntry === undefined ||
          otherEntry === undefined ||
          !writtenWithout(
            diaryEntryMarkdown(otherEntry.text, otherEntry.photos),
            diaryEntryMarkdown(beforeEntry.text, beforeEntry.photos),
            diaryEntryMarkdown(mineEntry.text, mineEntry.photos)
          )
        ) {
          continue;
        }
      }
      const mineFirst =
        shown.row.updated_at < row.row.updated_at ||
        (shown.row.updated_at === row.row.updated_at && here.hash < there.hash);
      const origins = originsOf([here, there]);
      let edits: { key: string; value: string }[] | undefined;
      let last = here;
      if (!newer && otherEntry !== undefined) {
        const documents = [mine.document, other.document],
          texts = [
            diaryEntryMarkdown(mineEntry.text, mineEntry.photos),
            diaryEntryMarkdown(otherEntry.text, otherEntry.photos)
          ],
          first = mineFirst ? 0 : 1;
        const base =
          before ??
          commonDocument(incoming, date, here, there) ??
          commonDocument(files, date, here, there);
        const baseEntry = base === undefined ? undefined : diaryDayEntry(base, date);
        const ink = mergeDiaryInk(
          baseEntry === undefined ? undefined : diaryInk(base ?? ""),
          diaryInk(documents[first]),
          diaryInk(documents[1 - first])
        );
        last = mineFirst ? there : here;
        edits = writeDiaryDay(
          date,
          documents[1 - first],
          mergeDiaryText(
            baseEntry === undefined
              ? undefined
              : diaryEntryMarkdown(baseEntry.text, baseEntry.photos),
            texts[first],
            texts[1 - first]
          ),
          ink.length > 0 || diaryInk(documents[1 - first]).length > 0 ? ink : undefined,
          origins
        );
        if (edits === undefined) {
          return "failed";
        }
      }
      if (edits === undefined || edits.length === 0) {
        // One version already is the result. Only what it knows is new.
        const manifest = parseJson(last === here ? files[key] : row.value).value;
        if (!isObject(manifest)) {
          return "failed";
        }
        const again = copyObject(manifest);
        again.origins = origins;
        edits = [{ key, value: JSON.stringify(again) }];
      }
      const next = queueDay(pending, edits, mineFirst ? row : shown);
      if (next === undefined) {
        return "failed";
      }
      pending = next;
    }
    if (pending === saved.value && Object.keys(drafts).length === 0) {
      return undefined;
    }
    if (pending === saved.value) {
      pending = copyObject(pending) as Outbox;
    }
    pending.drafts = {};
    const content = JSON.stringify(pending);
    const documents = project(rows, pending);
    if (documents === undefined) {
      return "failed";
    }
    return writeDocument(outboxFile, content, saved.expected, () => {
      projectedOutbox = content;
      publish(documents);
    });
  }

  function importResult(key: string): DiaryImportStatus {
    const saved = loadPending();
    if (saved === undefined) {
      return "failed";
    }
    const receipts = saved.value.imports;
    const result = isObject(receipts) ? receipts[key] : undefined;
    if (result === "ok") {
      return "ok";
    }
    return result === "conflict" ? "conflict" : "unavailable";
  }

  function importRows(
    key: string,
    changes: RemoteWrite[],
    syncEnabled: boolean
  ): DiaryImportStatus | (() => DiaryImportStatus) {
    if (writing()) {
      return "retry";
    }
    if (released) {
      return "unavailable";
    }
    const saved = loadPending();
    storageFailed = saved === undefined || !restore(saved);
    if (storageFailed || saved === undefined) {
      return "failed";
    }
    const pending = saved.value,
      previous = pending.imports;
    if (
      isObject(previous) &&
      (previous[key] === "ok" || previous[key] === "conflict")
    ) {
      return previous[key] === "ok" ? "ok" : "conflict";
    }
    const writes: Write[] = [];
    const retained = isObject(pending.retained) ? copyObject(pending.retained) : {};
    let status: DiaryImportStatus = "ok";
    for (let i = 0; i < changes.length; i++) {
      const row = changes[i],
        index = indexKey(row.collection, row.id),
        existing = visibleRows[index];
      if (existing === undefined || existing.row.updated_at < row.updated_at) {
        if (local || !syncEnabled) {
          retained[index] = row;
        } else {
          writes.push(pendingWrite(row));
        }
      } else if (
        existing.row.updated_at === row.updated_at &&
        (existing.row.document !== row.document ||
          existing.row.deleted_at !== row.deleted_at)
      ) {
        status = "conflict";
        break;
      }
    }
    const next = enqueue(pending, status === "ok" ? writes : []);
    if (next !== undefined && status === "ok" && (local || !syncEnabled)) {
      next.retained = retained;
    }
    const projected = next === undefined ? undefined : project(rows, next);
    if (next === undefined || projected === undefined) {
      return "failed";
    }
    // The receipt and the original rows become durable in the same CAS.
    const receipts = isObject(previous) ? copyObject(previous) : {};
    receipts[key] = status;
    next.imports = receipts;
    const content = JSON.stringify(next);
    const write = writeDocument(outboxFile, content, saved.expected, () => {
      projectedOutbox = content;
      publish(projected);
    });
    function complete(result: WriteStatus): DiaryImportStatus {
      if (result === "ok") {
        return status;
      }
      if (result === "conflict") {
        return "retry";
      }
      return result === "missing" ? "failed" : result;
    }
    if (typeof write === "string") {
      return complete(write as Status);
    }
    const poll = write as () => WriteStatus;
    return () => complete(poll());
  }

  function collectUploads(
    limit: number,
    skipped: number[] | undefined
  ): { status: Status; writes: Upload[] } {
    const writes: Upload[] = [];
    if (local) {
      return { status: "ok", writes };
    }
    const saved = loadPending();
    if (saved === undefined) {
      return { status: "failed", writes };
    }
    const pending = saved.value;
    let bytes = 0;
    for (let i = 0; i < pending.writes.length && writes.length < limit; i++) {
      const write = pending.writes[i],
        row = pendingRow(write);
      if (row === undefined) {
        return { status: "failed", writes: [] };
      }
      const existing = rows[indexKey(row.collection, row.id)];
      if (
        skipped !== undefined &&
        existing !== undefined &&
        existing.row.updated_at >= row.updated_at
      ) {
        skipped.push(write.sequence);
        continue;
      }
      // Only bound exchange payloads. Queue inspection must see every pending row.
      if (skipped !== undefined) {
        bytes += byteLength(row.document);
        if (bytes > 3 * 131056 && writes.length > 0) break;
      }
      writes.push({
        sequence: write.sequence,
        collection: row.collection,
        id: row.id,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
        note_bytes: 0,
        document: row.document
      });
    }
    return { status: "ok", writes };
  }

  function uploads(limit: number): { status: Status; writes: Upload[] } {
    return collectUploads(limit, undefined);
  }

  function startSync(upload = true, limit = 200): {
    status: Status;
    exchange: Exchange | undefined;
  } {
    if (local || released || writing()) {
      return { status: "unavailable", exchange: undefined };
    }
    storageFailed = !restore();
    const since = server,
      inbox = createInbox(since);
    const baseline = replicaText;
    const sent: number[] = [];
    const outgoing = collectUploads(
      upload && baseline !== undefined && Math.abs(Date.now() - looked) < 10000
        ? Math.min(200, limit)
        : 0,
      sent
    );
    if (storageFailed || inbox === undefined || outgoing.status !== "ok") {
      return { status: "failed", exchange: undefined };
    }
    const staged = inbox;
    for (const write of outgoing.writes) {
      const version =
        diaryFileDate(write.id) === 0
          ? undefined
          : dayVersion(cell({ ...write })?.value);
      if (version !== undefined) {
        delete unseen[version.hash];
      }
    }
    let finished = false,
      first = true;
    let pendingDays: (() => WriteStatus) | undefined;
    let pendingReplica: (() => WriteStatus) | undefined;
    let pendingAck: (() => WriteStatus) | undefined;
    let replicaCommitted = false;
    function request(): Request {
      const progress = staged.progress();
      return {
        since,
        cursor: progress.cursor,
        complete: progress.complete,
        writes: first ? outgoing.writes : []
      };
    }
    function stage(cursor: string, page: Page): Status {
      if (
        finished ||
        released ||
        !validCursor(page.cursor, since) ||
        page.records.length > downloadPageLimit
      ) {
        return "invalid";
      }
      for (let i = 0; i < page.records.length; i++) {
        if (cell(page.records[i]) === undefined) {
          return "invalid";
        }
      }
      if (!staged.stage(cursor, page)) {
        return "invalid";
      }
      first = false;
      return "ok";
    }
    function saveReplica(): DiaryWrite | "pending" {
      const progress = staged.progress();
      if (!progress.complete || server !== since || replicaText !== baseline) {
        return "conflict";
      }
      const changes = staged.records(),
        updated = copyObject(rows) as Record<string, Cell>;
      for (let i = 0; i < changes.length; i++) {
        const row = changes[i],
          next = cell(row),
          key = indexKey(row.collection, row.id);
        if (next === undefined) {
          return "invalid";
        }
        updated[key] = next;
      }
      for (let i = 0; i < outgoing.writes.length; i++) {
        const uploaded = outgoing.writes[i],
          confirmed = updated[indexKey(uploaded.collection, uploaded.id)];
        if (
          confirmed === undefined ||
          (confirmed.row.document !== uploaded.document &&
            confirmed.row.updated_at < uploaded.updated_at)
        ) {
          return "failed";
        }
        if (!sent.includes(uploaded.sequence)) {
          sent.push(uploaded.sequence);
        }
      }
      if (
        baseline !== undefined &&
        progress.version === since &&
        changes.length === 0
      ) {
        replicaCommitted = true;
        return "ok";
      }
      const pending = loadPending();
      if (pending === undefined) {
        return "failed";
      }
      if (!local) {
        // What this device wrote since the exchange began is not projected yet.
        if (!restore(pending)) {
          return "failed";
        }
        const joined = joinDays(pending, changes, updated);
        if (typeof joined === "string") {
          return joined === "ok" ? saveReplica() : (joined as Status);
        }
        if (joined !== undefined) {
          pendingDays = joined as () => WriteStatus;
          return "pending";
        }
      }
      const documents = project(updated, pending.value);
      if (documents === undefined) {
        return "failed";
      }
      const records = Object.keys(updated).map((key) => updated[key].row);
      const content = JSON.stringify({
        cursor: progress.version,
        rows: records
      });
      const expected = baseline === undefined ? { missing: true } : { text: baseline };
      return writeDocument(replicaFile, content, expected, () => {
        rows = updated;
        server = progress.version;
        replicaText = content;
        projectedOutbox = pending.expected.text;
        publish(documents);
        replicaCommitted = true;
      });
    }
    function acknowledgeUploads(): DiaryWrite {
      if (sent.length === 0) {
        finished = true;
        looked = Date.now();
        return "ok";
      }
      const saved = loadPending();
      if (saved === undefined) {
        return "failed";
      }
      const pending = saved.value;
      const remaining = acknowledge(pending, sent);
      if (remaining === undefined) {
        return "failed";
      }
      const documents = project(rows, remaining);
      if (documents === undefined) {
        return "failed";
      }
      const content = JSON.stringify(remaining);
      return writeDocument(outboxFile, content, saved.expected, () => {
        projectedOutbox = content;
        publish(documents);
        finished = true;
        looked = Date.now();
      });
    }
    function finish(): WriteStatus {
      if (finished) {
        return "ok";
      }
      if (released) {
        return "unavailable";
      }
      if (pendingAck !== undefined) {
        return pendingAck();
      }
      if (!replicaCommitted) {
        if (pendingDays !== undefined) {
          const outcome = pendingDays();
          if (outcome !== "ok") {
            return outcome as WriteStatus;
          }
          pendingDays = undefined;
        }
        // Let the editor commit a draft before projecting an incoming day.
        // Always finish an already-started storage write so saves cannot deadlock.
        if (pendingReplica === undefined && canApply !== undefined && !canApply()) {
          return "pending";
        }
        // A crash after saving the snapshot leaves safe, replayable outbox
        // entries. Acknowledging first could lose the only local copy.
        const result =
          pendingReplica === undefined
            ? writing()
              ? "pending"
              : saveReplica()
            : pendingReplica();
        if (typeof result !== "string") {
          pendingReplica = result as () => WriteStatus;
          return "pending";
        }
        if (result !== "ok") {
          return result as WriteStatus;
        }
      }
      const ack = acknowledgeUploads();
      if (typeof ack === "string") {
        return ack as Status;
      }
      pendingAck = ack as () => WriteStatus;
      return "pending";
    }
    return { status: "ok", exchange: { request, stage, finish } };
  }

  // The open day's draft lives beside the outbox in this account's documents,
  // with the same protection, and is never queued for upload. Writes replace
  // the whole document atomically and never wait for or block a version.
  function draftWrite(started: DocumentWrite | undefined): DiaryWrite {
    if (released) {
      return "unavailable";
    }
    if (started === undefined) {
      return "failed";
    }
    const write = started;
    function poll(): WriteStatus {
      return write.failed() ? "failed" : write.done() ? "ok" : "pending";
    }
    const ready = poll();
    return ready === "pending" ? poll : (ready as Status);
  }
  // Slow storage still reads a draft whose removal is on its way.
  let draftRemoved = false;
  function draft(): DiaryDraft | undefined {
    if (released || draftRemoved) {
      return undefined;
    }
    const loaded = scoped.read(diaryDraftFile);
    return !loaded.ok || loaded.missing ? undefined : decodeDiaryDraft(loaded.text);
  }
  function writeDraft(value: DiaryDraft): DiaryWrite {
    draftRemoved = false;
    return draftWrite(
      released ? undefined : scoped.write(diaryDraftFile, encodeDiaryDraft(value))
    );
  }
  function removeDraft(): DiaryWrite {
    draftRemoved = true;
    return draftWrite(released ? undefined : scoped.remove(diaryDraftFile));
  }

  function release() {
    released = true;
    kept.close();
    if (photos !== undefined) {
      photos.release();
    }
    files = {};
    rows = {};
    visibleRows = {};
    gallery = undefined;
    qualified = [];
  }
  function reload() {
    storageFailed = !restore();
  }
  reload();
  const store: AccountSyncStore = { startSync, uploads };
  return {
    store,
    achievementDays: () =>
      released || storageFailed || generation === 0
        ? undefined
        : {
            revision: String(generation),
            days: qualified,
            photos: photosCount
          },
    openRecord,
    read,
    day,
    dayPhotos,
    photoDownload,
    photoRoot: () => (released ? undefined : kept.root()),
    addPhotos,
    removePhoto,
    trashedPhotos: () =>
      Object.keys(visibleRows)
        .map((key) => visibleRows[key].row)
        .filter(
          (row) =>
            row.collection === photoCollection &&
            rowPhoto(row)?.trashed_from === photoOrigin
        )
        .map((row) => row.id),
    sealRecord,
    uploads: {
      photosWaiting: () => photosWaiting,
      photoTask,
      sealPhoto: (part) => photos?.sealFile(part.hash, part.source, part.target),
      discardSealed: (part) => kept.remove(sealedName(part.hash)),
      photoStored,
      photoMoved
    },
    save,
    draft,
    writeDraft,
    removeDraft,
    importRows,
    importResult,
    photoFiles: kept,
    photoDetails: (hash) => {
      const entity = visibleRows[indexKey(photoCollection, hash)]?.row;
      const legacy = visibleRows[indexKey(mediaCollection, legacyPhotoPrefix + hash)];
      const old = legacy === undefined ? undefined : parseJson(legacy.value).value;
      return photoDetails(rowPhoto(entity) ?? (isObject(old) ? old : {}));
    },
    scanBackup,
    backupDays: exportDays,
    planBackup,
    importBackup,
    planBackupJob,
    writing,
    reload,
    release
  };
}
