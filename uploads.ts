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

export interface WaitingPhoto {
  id: string;
  parts: PhotoPart[];
}

/** The part of a journal that keeps photos until the account has them. */
export interface PhotoQueue {
  photosWaiting: () => boolean;
  waitingPhoto: (skipped: Record<string, boolean>) => WaitingPhoto | undefined;
  sealPhoto: (part: PhotoPart) => (() => FileSealing) | undefined;
  discardSealed: (part: PhotoPart) => void;
  /** Hands the photo to the ordinary sync, with a blob for each of its parts. */
  photoUploaded: (id: string, blobs: PhotoBlob[]) => DiaryWrite;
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

/** Sends one photo after another. Nothing about a transfer is stored: the same
 * picture always has the same address, so after an interruption it is sent again. */
export function startPhotoUploads(
  queue: PhotoQueue,
  access: PhotoAccess,
  uploaded: () => void,
  full: () => void
): PhotoUploads {
  let photo: WaitingPhoto | undefined;
  let blobs: PhotoBlob[] = [];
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
    if (photo !== undefined && blobs.length < photo.parts.length) {
      queue.discardSealed(photo.parts[blobs.length]);
    }
    photo = undefined;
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

  function send(current: WaitingPhoto, blob: PhotoBlob) {
    if (authorization === undefined) {
      authorization = access.authorizeBlob("entity", blob.address, "store");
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
    const request = start({
      url: prepared.url,
      method: "PUT",
      headers: [
        ...prepared.headers,
        { name: "Content-Type", value: "application/octet-stream" }
      ],
      body: "",
      bodyFile: current.parts[blobs.length].target,
      timeout: 120000,
      maxBytes: 4096
    });
    if (request.state === "started") {
      transfer = request.id;
    } else {
      later();
    }
  }

  function receive(current: WaitingPhoto, blob: PhotoBlob) {
    const reply = poll(transfer);
    if (reply.state === "pending") {
      return;
    }
    transfer = 0;
    if (reply.state === "done" && reply.status === 204) {
      queue.discardSealed(current.parts[blobs.length]);
      blobs.push(blob);
      sealed = undefined;
      return;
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
  }

  function advance() {
    if (saving !== undefined) {
      finished(saving());
      return;
    }
    if (photo === undefined) {
      if (access.session() === undefined) {
        return;
      }
      photo = queue.waitingPhoto(skipped);
      if (photo === undefined) {
        skipped = {};
        later();
      }
      return;
    }
    if (blobs.length === photo.parts.length) {
      const result = queue.photoUploaded(photo.id, blobs);
      if (typeof result === "string") {
        finished(result as string);
      } else {
        saving = result as () => string;
      }
      return;
    }
    if (sealed === undefined) {
      sealing ??= queue.sealPhoto(photo.parts[blobs.length]);
      const result = sealing?.();
      if (result?.state === "pending") {
        return;
      }
      sealing = undefined;
      if (result === undefined || result.state === "failed") {
        // Its file can't be read. The others need not wait for it.
        skipped[photo.id] = true;
        reset();
        return;
      }
      sealed = { address: result.address, size: result.size };
    }
    if (transfer === 0) {
      send(photo, sealed);
    } else {
      receive(photo, sealed);
    }
  }

  function due(): number {
    return photo !== undefined || queue.photosWaiting() ? next : Infinity;
  }

  function frame() {
    if (Date.now() < due()) {
      return;
    }
    next = Date.now() + (photo === undefined ? 1000 : step);
    advance();
  }

  return { frame, due, stop: reset };
}
