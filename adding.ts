import { cancel, importPhotos, poll } from "ziran/files/photos";
import type { PhotoFiles } from "./photo-files";
import type { PhotoFile, PhotoPicker } from "ziran/files/photos";

/** A chosen picture and its small copy, both already on this device. */
export interface NewPhoto {
  photo: PhotoFile;
  preview: PhotoFile;
}

/** Where chosen pictures go, for one day of one journal. */
export interface PhotoTarget {
  root: string;
  /** Names the pictures in the journal; the answer gives their embeds. */
  save: (photos: NewPhoto[]) => { result: string | (() => string); embeds: string[] };
}

/** Browser picks arrive in a temporary workspace. Keep both sizes in the
 * journal's storage before publishing records or inserting any links. */
export function saveChosenPhotos(
  items: NewPhoto[],
  persist: PhotoFiles["persist"],
  current: () => boolean,
  record: () => { result: string | (() => string); embeds: string[] }
): { result: string | (() => string); embeds: string[] } {
  if (!current()) return { result: "unavailable", embeds: [] };
  if (!persist) return record();
  const files: PhotoFile[] = [];
  for (const item of items) files.push(item.photo, item.preview);
  const embeds: string[] = [];
  let index = 0;
  let write: (() => "working" | "done" | "failed") | undefined;
  let result: string | (() => string) | undefined;
  const save = persist;
  function step(): string {
    if (!current()) return "unavailable";
    if (index < files.length) {
      const file = files[index];
      try {
        if (!write) write = save(file.file, file.bytes);
        const status = write();
        if (status === "failed") return "failed";
        if (status === "done") {
          write = undefined;
          index++;
        }
      } catch {
        return "failed";
      }
      return "pending";
    }
    if (result === undefined) {
      const added = record();
      result = added.result;
      for (const embed of added.embeds) embeds.push(embed);
    }
    return typeof result === "string" ? result : result();
  }
  return { result: step, embeds };
}

export type PhotoProblem = "" | "format" | "failed" | "storage";

export interface PhotoAdding {
  /** Works on; true once it is finished. */
  frame: () => boolean;
  /** Whether pictures are being prepared rather than chosen. */
  preparing: () => boolean;
  embeds: () => string[];
  problem: () => PhotoProblem;
  cancel: () => void;
}

/* The longest side of a kept photo, enough for a full screen and for an A5 print. */
const longest = 2560;
const preview = 512;
const quality = 85;
const atOnce = 10;

export function startAddingPhotos(
  picker: PhotoPicker,
  target: PhotoTarget
): PhotoAdding | undefined {
  const started = importPhotos(picker, target.root, {
    count: atOnce,
    edge: longest,
    preview,
    quality
  });
  if (started.state !== "started") {
    return undefined;
  }
  let id = started.id;
  let preparing = false;
  let problem: PhotoProblem = "";
  let embeds: string[] = [];
  let saving: (() => string) | undefined;

  function saved(status: string): boolean {
    saving = undefined;
    if (status !== "ok") {
      problem = "failed";
      embeds = [];
    }
    return true;
  }

  function frame(): boolean {
    if (saving !== undefined) {
      const status = saving();
      return status === "pending" ? false : saved(status);
    }
    if (id === 0) {
      return true;
    }
    const reply = poll(id);
    if (reply.state === "pending") {
      preparing = reply.count > 0;
      return false;
    }
    id = 0;
    if (reply.state !== "done") {
      problem = reply.state === "cancelled" ? "" : "failed";
      return true;
    }
    const photos: NewPhoto[] = [];
    for (const item of reply.photos) {
      if (item.photo !== undefined) {
        photos.push({ photo: item.photo, preview: item.preview });
      } else {
        problem = item.error === "format" ? "format" : "failed";
      }
    }
    if (photos.length === 0) {
      return true;
    }
    const written = target.save(photos);
    embeds = written.embeds;
    if (typeof written.result === "string") {
      return saved(written.result);
    }
    saving = written.result;
    return false;
  }

  return {
    frame,
    preparing: () => preparing,
    embeds: () => embeds,
    problem: () => problem,
    cancel() {
      if (id !== 0) {
        cancel(id);
        id = 0;
      }
    }
  };
}
