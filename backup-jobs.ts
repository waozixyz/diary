import { parseJson } from "ziran";
import { decodeHex, encodeHex } from "ziran/bytes/hex";
import { createSha256 } from "ziran/crypto/sha256";
import { workspace } from "ziran/files/workspace";
import type { FileWriter, Workspace } from "ziran/files/workspace";
import { isObject } from "ziran/json/json";
import type { RemoteWrite } from "ziran/sync/inbox";
import { cell } from "./account";
import type {
  DiaryBackupPlan,
  DiaryBackupPlanner,
  DiaryBackupSource,
  DiaryJournal,
  DiaryWrite
} from "./account";
import { resolvePhotoDownload } from "./attachments";
import type { PhotoDownload } from "./attachments";
import {
  backupDays,
  movedPhotos,
  photoDetails,
  photoFile,
  pictureType,
  readDiaryBackup,
  smallPhotoFile,
  writeDiaryBackup
} from "./backup";
import type {
  DiaryBackup,
  DiaryBackupDay,
  DiaryBackupPhoto,
  DiaryBackupPicture
} from "./backup";
import { dayName, diaryCollection } from "./changes";
import { diaryInkSvg } from "./handwriting";
import { legacyPhotoPrefix, mediaCollection, photoCollection } from "./library";
import { copyPhoto, writeParts } from "./photo-copy";
import type { PhotoCopy } from "./photo-copy";
import { photoFileName } from "./photo-files";
import { diaryPhotoReferences } from "./records";

/** What this needs of a Writer and an Archive of ziran/zip. */
export interface BackupWriter {
  write: (root: string, name: string, entry: string) => void;
  writestr: (entry: string, data: string) => void;
}
export interface BackupArchive {
  entries: () => { name: string; size: number }[];
  readText: (entry: string, maxBytes: number) => string;
  extractChecked: (
    entry: string,
    size: number,
    sha256: string,
    root: string,
    name: string
  ) => boolean;
}

export type BackupState = "working" | "done" | "failed";

export interface BackupJob {
  /** Works on; call it once per frame until it says something else than "working". */
  step: () => BackupState;
  /** Gives up, and nothing of an import stays. One that is being saved already goes on
      to its end. */
  stop: () => void;
}

export interface DiaryExport extends BackupJob {
  progress: {
    /** Days in the snapshot taken after pending drafts were saved. */
    days: number;
    photos: number;
    done: number;
    /** Photos and days that could not be copied. */
    missing: number;
  };
}

export interface DiaryImport extends BackupJob {
  added: {
    days: number;
    photos: number;
    /** Photos this device has no place for. */
    skipped: number;
  };
  /** How many photos this import would place here, and how many are placed
      or left out so far. */
  progress: { photos: number; done: number };
}

export interface DiaryBackupAccess {
  current: () => boolean;
  count: () => { days: number; photos: number; photoBytes: number };
  countJob: () => {
    step: () => BackupState;
    result: { days: number; photos: number; photoBytes: number };
  };
  /** Adds Diary's files under FOLDER, a name that ends in "/". */
  write: (zip: BackupWriter, folder: string, photos: boolean) => DiaryExport;
  /** Undefined for damaged files. */
  read: (archive: BackupArchive, folder: string) => DiaryBackup | undefined;
  /** What an import would do here. */
  plan: (backup: DiaryBackup, restore: boolean) => DiaryBackupPlan | undefined;
  /** Read-only preview that yields between groups of days. */
  preview: (backup: DiaryBackup) => {
    step: () => BackupState;
    plan: () => DiaryBackupPlan | undefined;
  } | undefined;
  /** All or nothing. RESTORE also brings back days that were emptied here since. */
  add: (
    backup: DiaryBackup,
    options: { restore: boolean; photos?: { archive: BackupArchive; folder: string } }
  ) => DiaryImport;
}

const textLimit = 128 * 1024 * 1024;
const pagesAtOnce = 20;
const savingTime = 10000;
/** New work of one step of an import or an export, in milliseconds. One photo
    that the archive or the files module hands over in one piece may take longer. */
const stepBudget = 15;

/** The photos the days show, each place once. */
function shownPhotos(days: DiaryBackupDay[]): string[] {
  const seen = new Set<string>();
  for (const day of days) {
    for (const photo of diaryPhotoReferences(day.text, [])) {
      seen.add(photo.destination);
    }
  }
  return [...seen];
}

/** Whether the picture is on this device, also as kept encrypted parts. */
function atHand(plan: PhotoDownload): boolean {
  return (
    plan.file !== undefined ||
    plan.replica !== undefined ||
    (plan.chunks.length > 0 &&
      plan.chunks.every(
        (chunk) => plan.sealed?.path(chunk.address, chunk.size) !== undefined
      ))
  );
}

function createExport(
  source: DiaryBackupSource,
  zip: BackupWriter,
  folder: string,
  photos: boolean
): DiaryExport {
  const { journal } = source;
  const progress = { days: 0, photos: 0, done: 0, missing: 0 };
  const files = journal.photoFiles;
  const backup: DiaryBackup = { days: [], photos: [] };
  /** The file of each place a photo is shown at. */
  const places = new Map<string, string>();
  let state: BackupState = "working";
  let started = false;
  let scan: ReturnType<DiaryJournal["scanBackup"]>;
  /** The places of each photo that is still to come. */
  let waiting: string[][] = [];
  let pages = 0;
  let room: Workspace | undefined;
  let photo: DiaryBackupPhoto | undefined;
  let copying:
    | { plan: PhotoDownload; small: boolean; copy: PhotoCopy; again: boolean }
    | undefined;
  let offline = false;

  function end(next: BackupState): BackupState {
    copying?.copy.stop();
    copying = undefined;
    room?.close();
    room = undefined;
    state = next;
    return next;
  }

  function copy(plan: PhotoDownload, small: boolean, again: boolean) {
    room = room ?? workspace("diary-backup");
    copying = {
      plan,
      small,
      again,
      copy: copyPhoto(plan, source.access, room, "picture")
    };
  }

  /** The picture lies as NAME in ROOT. */
  function put(
    plan: PhotoDownload,
    small: boolean,
    root: string,
    name: string,
    type: string
  ) {
    const picture: DiaryBackupPicture = { hash: plan.hash, size: plan.size, type };
    if (small && photo !== undefined) {
      photo.small = picture;
      zip.write(root, name, folder + smallPhotoFile(picture));
    } else {
      const next: DiaryBackupPhoto = {
        ...picture,
        names: [],
        details: journal.photoDetails(plan.hash)
      };
      photo = next;
      backup.photos.push(next);
      zip.write(root, name, folder + photoFile(next));
    }
  }

  /** The small copy follows its photo; without one the import still works. */
  function follow(destination: string, plan: PhotoDownload) {
    const small = journal.photoDownload(destination, true);
    if (
      small !== undefined &&
      small.hash !== plan.hash &&
      (!offline || atHand(small))
    ) {
      begin(small, true);
    }
  }

  function begin(plan: PhotoDownload, small: boolean) {
    const root = files.root();
    if (plan.file !== undefined && root !== undefined) {
      put(plan, small, root, photoFileName(plan.hash), plan.type);
    } else {
      copy(plan, small, false);
    }
  }

  // Enumerate references after taking the day snapshot. Keep the first
  // occurrence of each destination and group aliases in their original order.
  let scanning = 0;
  const seen = new Set<string>();
  const groups = new Map<string, string[]>();
  function scanPhotos() {
    const startedAt = Date.now();
    do {
      const day = backup.days[scanning++];
      for (const { destination } of diaryPhotoReferences(day.text, [])) {
        if (seen.has(destination)) continue;
        seen.add(destination);
        const key = journal.photoDownload(destination, false)?.hash ?? destination;
        const group = groups.get(key);
        if (group === undefined) groups.set(key, [destination]);
        else group.push(destination);
      }
    } while (scanning < backup.days.length && Date.now() - startedAt < stepBudget);
    if (scanning === backup.days.length) {
      waiting = [...groups.values()];
      progress.photos = waiting.length;
      groups.clear();
      seen.clear();
    }
  }

  function settle(destinations: string[]) {
    const known = photo;
    if (known === undefined) {
      progress.missing++;
    } else {
      for (const destination of destinations) {
        places.set(destination, photoFile(known));
        if (destination.startsWith("diary:")) {
          known.names.push(destination.slice(6));
        }
      }
    }
    photo = undefined;
    waiting.shift();
    progress.done++;
  }

  function advancePhoto(destinations: string[]) {
    const destination = destinations[0];
    const current = copying;
    if (current === undefined) {
      const plan = journal.photoDownload(destination, false);
      // Once the photo is there, its small copy is done as well.
      if (photo === undefined && plan !== undefined && (!offline || atHand(plan))) {
        begin(plan, false);
        if (copying === undefined) {
          follow(destination, plan);
        }
        return;
      }
      settle(destinations);
      return;
    }
    const result = current.copy.frame();
    if (result === "working") {
      return;
    }
    const { plan, small, again } = current;
    copying = undefined;
    if (result === "offline" && !again && source.access?.session() !== undefined) {
      copy(plan, small, true);
      return;
    }
    // Without a connection the others would each wait for as long.
    offline = offline || result === "offline";
    if (result === "done" && room !== undefined) {
      const file = room.open("picture", plan.size);
      const type = pictureType(file.read(0, 16)) || plan.type;
      file.close();
      put(plan, small, room.root(), "picture", type);
      room.remove("picture");
    }
    if (small || photo === undefined) {
      settle(destinations);
    } else {
      follow(destination, plan);
    }
  }

  function page(day: DiaryBackupDay) {
    const date = dayName(day.date);
    let text = movedPhotos(day.text, (destination) => places.get(destination));
    day.handwriting.forEach((ink, index) => {
      const drawing = "drawings/" + date + "-" + (index + 1) + ".svg";
      zip.writestr(folder + drawing, diaryInkSvg(ink));
      text += (text === "" ? "" : "\n\n") + "![](" + drawing + ")";
    });
    zip.writestr(folder + date + ".md", text + "\n");
  }

  function advance(): BackupState {
    if (!source.current()) {
      return end("failed");
    }
    if (!started) {
      if (!scan) {
        if (!source.saved()) return "working";
        scan = journal.scanBackup(true);
        if (!scan) return end("failed");
      }
      if (!scan.step(10)) return "working";
      const saved = scan.result;
      scan = undefined;
      started = true;
      backup.days = saved.days;
      progress.days = saved.days.length;
      progress.missing = saved.unreadable;
      return "working";
    }
    if (photos && scanning < backup.days.length) {
      scanPhotos();
      return "working";
    }
    if (waiting.length > 0) {
      advancePhoto(waiting[0]);
      return "working";
    }
    if (pages < backup.days.length) {
      for (const day of backup.days.slice(pages, pages + pagesAtOnce)) {
        page(day);
      }
      pages += pagesAtOnce;
      return "working";
    }
    zip.writestr(folder + "diary.json", writeDiaryBackup(backup));
    return end("done");
  }

  return {
    progress,
    step: () =>
      attempt(
        () => (state === "working" ? advance() : state),
        () => end("failed")
      ),
    stop: () => {
      if (state === "working") {
        end("failed");
      }
    }
  };
}

function attempt(work: () => BackupState, fail: () => BackupState): BackupState {
  try {
    return work();
  } catch {
    return fail();
  }
}

function createImport(
  source: DiaryBackupSource,
  backup: DiaryBackup,
  restore: boolean,
  from: { archive: BackupArchive; folder: string } | undefined
): DiaryImport {
  const { journal } = source;
  const files = journal.photoFiles;
  const added = { days: 0, photos: 0, skipped: 0 };
  const progress = { photos: 0, done: 0 };
  const placed: DiaryBackupPhoto[] = [];
  const leftOut: DiaryBackupPhoto[] = [];
  /** Files that were not here before. */
  const written: string[] = [];
  const savingPhotos: (() => BackupState)[] = [];
  function keep(name: string, size: number) {
    if (files.persist) savingPhotos.push(files.persist(name, size));
  }
  const started = Date.now();
  let state: BackupState = "working";
  let waiting: DiaryBackupPhoto[] | undefined;
  let records:
    | {
        photo: DiaryBackupPhoto;
        writer: FileWriter;
        hash: ReturnType<typeof createSha256>;
        work: ReturnType<typeof writeParts>;
      }
    | undefined;
  let write: DiaryWrite | undefined;
  /** A photo whose files are still to come, one extract per call. */
  let extracting: { photo: DiaryBackupPhoto; small: boolean } | undefined;
  /** The merge that PLAN describes, kept until the import uses it. */
  let planner: DiaryBackupPlanner | undefined;

  function end(next: BackupState): BackupState {
    state = next;
    records?.writer.abort();
    records?.hash.close();
    records = undefined;
    extracting = undefined;
    if (next !== "done") {
      added.days = added.photos = added.skipped = 0;
      progress.photos = progress.done = 0;
      for (const name of written) {
        files.remove(name);
      }
    }
    return next;
  }

  function extract(picture: DiaryBackupPicture, name: string): boolean {
    const root = files.root();
    const file = photoFileName(picture.hash);
    if (files.path(picture.hash, picture.size) !== undefined) {
      return true;
    }
    if (from === undefined || root === undefined) {
      return false;
    }
    written.push(file);
    const extracted = from.archive.extractChecked(
      from.folder + name,
      picture.size,
      picture.hash,
      root,
      file
    );
    if (extracted) keep(file, picture.size);
    return extracted;
  }

  /** Starts one photo; false when it is damaged or there is no room for it. Its
      files follow, one extract per call, so a step stays quick. */
  function place(photo: DiaryBackupPhoto): boolean {
    const parts = photo.parts;
    if (parts !== undefined) {
      if (files.path(photo.hash, photo.size) !== undefined) {
        settled(photo);
        return true;
      }
      const writer = files.create(photoFileName(photo.hash), photo.size);
      if (writer === undefined) {
        return false;
      }
      const hash = createSha256();
      records = {
        photo,
        writer,
        hash,
        work: writeParts(writer, parts, (bytes) => hash.update(bytes))
      };
      return true;
    }
    if (
      files.path(photo.hash, photo.size) !== undefined &&
      (photo.small === undefined ||
        files.path(photo.small.hash, photo.small.size) !== undefined)
    ) {
      settled(photo);
      return true;
    }
    if (from === undefined || files.root() === undefined) {
      return false;
    }
    extracting = { photo, small: false };
    return true;
  }

  function settled(photo: DiaryBackupPhoto): void {
    placed.push(photo);
    progress.done++;
  }

  function saving(current: DiaryWrite): BackupState {
    const status =
      typeof current === "string" ? (current as string) : (current as () => string)();
    if (status === "pending") {
      return "working";
    }
    write = undefined;
    if (status === "conflict") {
      // Something else was saved in between: look again and join anew.
      waiting = undefined;
      planner = undefined;
      return "working";
    }
    if (status !== "ok") {
      return end("failed");
    }
    if (source.current()) {
      source.changed();
    }
    return end("done");
  }

  /** One bounded piece of work. Progressed says something was placed, written or
      copied, so a step may take the next piece while it stays quick. */
  function unit(): { state: BackupState; progressed: boolean } {
    const active = write;
    if (active !== undefined) {
      return { state: saving(active), progressed: false };
    }
    if (!source.current()) {
      return { state: end("failed"), progressed: false };
    }
    if (savingPhotos.length) {
      const state = savingPhotos[0]();
      if (state === "failed") {
        return { state: end("failed"), progressed: true };
      }
      if (state === "done") {
        savingPhotos.shift();
      }
      return { state: "working", progressed: state === "done" };
    }
    const writing = records;
    if (writing !== undefined) {
      const result = writing.work.frame();
      if (result === "done") {
        const { photo, hash } = writing;
        records = undefined;
        written.push(photoFileName(photo.hash));
        if (encodeHex(hash.finish()) !== photo.hash) {
          return { state: end("failed"), progressed: true };
        }
        settled(photo);
        keep(photoFileName(photo.hash), photo.size);
        return { state: "working", progressed: true };
      }
      return {
        state: result === "failed" ? end("failed") : "working",
        progressed: true
      };
    }
    const current = extracting;
    if (current !== undefined) {
      const picture = current.small ? current.photo.small : current.photo;
      if (
        picture === undefined ||
        !extract(
          picture,
          current.small ? smallPhotoFile(picture) : photoFile(current.photo)
        )
      ) {
        extracting = undefined;
        return { state: end("failed"), progressed: true };
      }
      if (!current.small && current.photo.small !== undefined) {
        extracting = { photo: current.photo, small: true };
      } else {
        extracting = undefined;
        settled(current.photo);
      }
      return { state: "working", progressed: true };
    }
    if (waiting === undefined) {
      if (!source.saved()) {
        return {
          state: Date.now() - started > savingTime ? end("failed") : "working",
          progressed: false
        };
      }
      if (planner === undefined) {
        planner = journal.planBackupJob(backup, restore);
        if (planner === undefined) {
          return { state: end("failed"), progressed: false };
        }
        return { state: "working", progressed: false };
      }
      const piece = planner.step();
      if (piece === "failed") {
        return { state: end("failed"), progressed: false };
      }
      if (piece === "working") {
        return { state: "working", progressed: false };
      }
      const plan = planner.plan();
      if (plan === undefined) {
        return { state: end("failed"), progressed: false };
      }
      const missing = plan.photos.filter((photo) => !placed.includes(photo));
      progress.photos = plan.photos.length;
      if (files.root() === undefined || from === undefined) {
        waiting = [];
        for (const photo of missing) {
          if (!leftOut.includes(photo)) {
            leftOut.push(photo);
          }
        }
      } else {
        waiting = missing;
      }
      progress.done = placed.length + leftOut.length;
      return { state: "working", progressed: false };
    }
    const next = waiting.shift();
    if (next !== undefined) {
      return { state: place(next) ? "working" : end("failed"), progressed: true };
    }
    if (planner === undefined) {
      return { state: end("failed"), progressed: false };
    }
    const prepared = planner.import(placed, leftOut);
    if (!prepared) return { state: "working", progressed: false };
    const { result, plan } = prepared;
    write = result;
    if (plan !== undefined) {
      added.days = plan.added + plan.updated + (restore ? plan.deleted : 0);
      added.photos = plan.photos.filter((photo) => placed.includes(photo)).length;
      added.skipped = plan.photos.length - added.photos;
    }
    return { state: "working", progressed: false };
  }

  /** Keeps going while the step stays quick: small photos share one step, and one
      that the archive hands over in a single piece ends it and waits. */
  function advance(): BackupState {
    const began = Date.now();
    for (let i = 0; i < 64; i++) {
      const piece = unit();
      const result = piece.state;
      if (result !== "working" || !piece.progressed || Date.now() - began >= stepBudget) {
        return result;
      }
      // Leave a cancellation point before saving the journal, even on a fast disk.
      if (waiting?.length === 0 && !extracting && !records) return "working";
    }
    return "working";
  }

  return {
    added,
    progress,
    step: () =>
      attempt(
        () => (state === "working" ? advance() : state),
        () => end("failed")
      ),
    stop: () => {
      if (state === "working" && write === undefined) {
        end("failed");
      }
    }
  };
}

export function createDiaryBackup(source: DiaryBackupSource): DiaryBackupAccess {
  const { journal } = source;

  function countJob() {
    const seen = new Set<string>();
    const hashes = new Set<string>();
    const result = { days: 0, photos: 0, photoBytes: 0 };
    let scan: ReturnType<DiaryJournal["scanBackup"]>;
    let days: DiaryBackupDay[] | undefined;
    let at = 0;
    function step(): BackupState {
      if (!source.current()) return "failed";
      if (!days) {
        scan = scan ?? journal.scanBackup(false);
        if (!scan) return "failed";
        if (!scan.step(10)) return "working";
        days = scan.result.days;
        result.days = days.length;
        scan = undefined;
        if (days.length) return "working";
      }
      const start = Date.now();
      while (at < days.length) {
        for (const { destination } of diaryPhotoReferences(days[at++].text, [])) {
          if (seen.has(destination)) continue;
          seen.add(destination);
          const photo = journal.photoDownload(destination, false);
          if (!photo || hashes.has(photo.hash)) continue;
          hashes.add(photo.hash);
          result.photos++;
          result.photoBytes += photo.size;
        }
        if (Date.now() - start >= 10) return "working";
      }
      return "done";
    }
    return { step, result };
  }

  function count() {
    const job = countJob();
    let state = job.step();
    while (state === "working") state = job.step();
    return state === "done" ? job.result : { days: 0, photos: 0, photoBytes: 0 };
  }

  function read(archive: BackupArchive, folder: string): DiaryBackup | undefined {
    const sizes = new Map(archive.entries().map((entry) => [entry.name, entry.size]));
    const size = sizes.get(folder + "diary.json") ?? 0;
    if (size === 0 || size > textLimit) {
      return undefined;
    }
    try {
      const backup = readDiaryBackup(archive.readText(folder + "diary.json", size));
      return backup?.photos.every(
        (photo) =>
          sizes.get(folder + photoFile(photo)) === photo.size &&
          (photo.small === undefined ||
            sizes.get(folder + smallPhotoFile(photo.small)) === photo.small.size)
      )
        ? backup
        : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    current: source.current,
    count,
    countJob,
    write: (zip, folder, photos) => createExport(source, zip, folder, photos),
    read,
    plan: journal.planBackup,
    preview: (backup) => {
      const job = journal.planBackupJob(backup, false);
      return job ? { step: job.step, plan: job.plan } : undefined;
    },
    add: (backup, options) =>
      createImport(source, backup, options.restore, options.photos)
  };
}

/** The Diary of an older Breeze from the records of its database. */
export function olderDiaryBackup(rows: RemoteWrite[]): {
  backup: DiaryBackup;
  missing: number;
} {
  const files: Record<string, string> = {};
  const updated: Record<string, number> = {};
  const photoRows = new Map<string, RemoteWrite>();
  const media = new Map<string, string>();
  for (const row of rows) {
    const value = row.deleted_at === 0 ? cell(row)?.value : undefined;
    if (row.collection === photoCollection) {
      photoRows.set(row.id, row);
    } else if (value !== undefined && row.collection === mediaCollection) {
      media.set(row.id.slice(legacyPhotoPrefix.length), value);
    } else if (value !== undefined && row.collection === diaryCollection) {
      files[row.id] = value;
      updated[row.id] = row.updated_at;
    }
  }
  const { days, unreadable } = backupDays(files, (key) => updated[key]);
  const photos = new Map<string, DiaryBackupPhoto>();
  let missing = unreadable;
  for (const destination of shownPhotos(days)) {
    const plan = resolvePhotoDownload(
      destination,
      false,
      {
        files,
        entity: (hash) => photoRows.get(hash),
        legacy: (hash) => media.get(hash)
      },
      []
    );
    const parts = plan?.replica;
    const type =
      parts === undefined ? "" : pictureType(decodeHex(parts.part(0) ?? "") ?? []);
    if (plan === undefined || parts === undefined || type === "") {
      missing++;
      continue;
    }
    const { hash, size } = plan;
    const record = parseJson(photoRows.get(hash)?.document ?? media.get(hash) ?? "{}");
    const photo: DiaryBackupPhoto = photos.get(hash) ?? {
      hash,
      size,
      type,
      names: [],
      details: isObject(record.value) ? photoDetails(record.value) : {},
      parts
    };
    if (destination.startsWith("diary:")) {
      photo.names.push(destination.slice(6));
    }
    photos.set(hash, photo);
  }
  return { backup: { days, photos: [...photos.values()] }, missing };
}
