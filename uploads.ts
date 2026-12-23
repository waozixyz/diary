import { parseJson } from "ziran";
import { isObject } from "ziran/json/json";
import { cancel, poll, start } from "ziran/http/text";
import type { FileSealing } from "waozi/entity/encryption";
import type { BlobReadAuthorizationOperation } from "ziran/mesh/blob";
import type { DiaryWrite } from "./account";
import type { PhotoAccess } from "./photo";

/** One picture file of a photo: the photo itself, then its preview. */
export interface PhotoPart {
  hash: string;
  source: string;
  /** Where its sealed copy lies while it is sent. */
  target: string;
}

export interface PhotoBlob {
  address: string;
  size: number;
}

/** What the account's storage still has to learn about one photo. */
export type PhotoTask =
  | { kind: "store"; id: string; parts: PhotoPart[] }
  | { kind: "trash" | "restore"; id: string; addresses: string[] };

/** The part of a journal that keeps photos until the account has them. */
export interface PhotoQueue {
  photosWaiting: () => boolean;
  photoTask: (skipped: Record<string, boolean>) => PhotoTask | undefined;
  sealPhoto: (part: PhotoPart) => (() => FileSealing) | undefined;
  discardSealed: (part: PhotoPart) => void;
  /** Hands a stored photo to the ordinary sync, with a blob for each of its parts. */
  photoStored: (id: string, blobs: PhotoBlob[]) => DiaryWrite;
  /** Its blobs were moved to the trash or back, or are gone. */
  photoMoved: (id: string, kind: "trash" | "restore", gone: boolean) => DiaryWrite;
}

export interface PhotoUploads {
  frame: () => void;
  /** When frame() has work again, in Date.now() milliseconds. */
  due: () => number;
  stop: () => void;
}

const step = 100;
const firstDelay = 5000;
const longestDelay = 600000;
const fullDelay = 1800000;

function storageFull(body: string): boolean {
  const parsed = parseJson(body);
  return parsed.ok && isObject(parsed.value) && parsed.value.code === "storage_full";
}

/** Works on one photo after another. Nothing about a transfer is stored: the same
 * picture always has the same address, so after an interruption it is sent again. */
export function startPhotoUploads(
  queue: PhotoQueue,
  access: PhotoAccess,
  uploaded: () => void,
  full: () => void
): PhotoUploads {
  let task: PhotoTask | undefined;
  let blobs: PhotoBlob[] = [];
  let moved = 0,
    gone = false;
  let sealing: (() => FileSealing) | undefined;
  let sealed: PhotoBlob | undefined;
  let authorization: BlobReadAuthorizationOperation | undefined;
  let transfer = 0;
  let saving: (() => string) | undefined;
  let skipped: Record<string, boolean> = {};
  let next = 0,
    delay = firstDelay,
    reported = false;

  function reset() {
    authorization?.cancel();
    authorization = undefined;
    if (transfer !== 0) {
      cancel(transfer);
      transfer = 0;
    }
    if (task?.kind === "store" && blobs.length < task.parts.length) {
      queue.discardSealed(task.parts[blobs.length]);
    }
    task = undefined;
    moved = 0;
    gone = false;
    sealing = undefined;
    sealed = undefined;
    saving = undefined;
    blobs = [];
  }

  function later() {
    reset();
    next = Date.now() + delay;
    delay = Math.min(longestDelay, delay * 2);
  }

  function finished(result: string) {
    if (result === "pending") {
      return;
    }
    if (result !== "ok") {
      later();
      return;
    }
    reset();
    delay = firstDelay;
    reported = false;
    uploaded();
  }

  function send(address: string, action: "store" | "trash" | "restore", file?: string) {
    if (authorization === undefined) {
      authorization = access.authorizeBlob("entity", address, action);
      if (authorization === undefined) {
        later();
        return;
      }
    }
    const prepared = authorization.poll();
    if (prepared.state === "pending") {
      return;
    }
    authorization = undefined;
    if (prepared.state !== "ready") {
      later();
      return;
    }
    const headers = [
      ...prepared.headers,
      { name: "Content-Type", value: "application/octet-stream" }
    ];
    const request =
      file === undefined
        ? start({
            url: prepared.url,
            method: "POST",
            headers,
            body: "",
            timeout: 45000,
            maxBytes: 4096
          })
        : start({
            url: prepared.url,
            method: "PUT",
            headers,
            body: "",
            bodyFile: file,
            timeout: 120000,
            maxBytes: 4096
          });
    if (request.state === "started") {
      transfer = request.id;
    } else {
      later();
    }
  }

  /** The answer's status once it is there; a failure waits before the next try. */
  function receive(expected: number[]): number {
    const reply = poll(transfer);
    if (reply.state === "pending") {
      return 0;
    }
    transfer = 0;
    if (reply.state === "done" && expected.includes(reply.status)) {
      return reply.status;
    }
    const noSpace =
      reply.state === "done" && reply.status === 413 && storageFull(reply.body);
    later();
    if (noSpace) {
      next = Date.now() + fullDelay;
      if (!reported) {
        reported = true;
        full();
      }
    }
    return 0;
  }

  function record(result: DiaryWrite) {
    if (typeof result === "string") {
      finished(result as string);
    } else {
      saving = result as () => string;
    }
  }

  function move(kind: "trash" | "restore", id: string, addresses: string[]) {
    if (moved === addresses.length) {
      record(queue.photoMoved(id, kind, gone));
    } else if (transfer === 0) {
      send(addresses[moved], kind);
    } else {
      const status = receive([204, 404]);
      if (status !== 0) {
        gone = gone || status === 404;
        moved++;
      }
    }
  }

  function advance() {
    if (saving !== undefined) {
      finished(saving());
      return;
    }
    const current = task;
    if (current === undefined) {
      if (access.session() === undefined) {
        return;
      }
      task = queue.photoTask(skipped);
      if (task === undefined) {
        skipped = {};
        later();
      }
      return;
    }
    if (current.kind !== "store") {
      move(current.kind, current.id, current.addresses);
      return;
    }
    if (blobs.length === current.parts.length) {
      record(queue.photoStored(current.id, blobs));
      return;
    }
    const part = current.parts[blobs.length];
    if (sealed === undefined) {
      sealing ??= queue.sealPhoto(part);
      const result = sealing?.();
      if (result?.state === "pending") {
        return;
      }
      sealing = undefined;
      if (result === undefined || result.state === "failed") {
        // Its file can't be read. The others need not wait for it.
        skipped[current.id] = true;
        reset();
        return;
      }
      sealed = { address: result.address, size: result.size };
    }
    const blob = sealed;
    if (transfer === 0) {
      send(blob.address, "store", part.target);
    } else if (receive([204]) !== 0) {
      queue.discardSealed(part);
      blobs.push(blob);
      sealed = undefined;
    }
  }

  function due(): number {
    return task !== undefined || queue.photosWaiting() ? next : Infinity;
  }

  function frame() {
    if (Date.now() < due()) {
      return;
    }
    next = Date.now() + (task === undefined ? 1000 : step);
    advance();
  }

  return { frame, due, stop: reset };
}
