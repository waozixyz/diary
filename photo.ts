import type { ImageHandle } from "ziran";
import {
  appendImage,
  appendImageFile,
  appendRecordImage,
  beginChunk,
  beginImage,
  cancelImage,
  finishImage,
  pollImage
} from "ziran/graphics/image";
import { cancel, pollBytes, readBytes, startBytes } from "ziran/http/text";
import type { BlobReadAuthorizationOperation } from "ziran/mesh/blob";
import type { BoundSession } from "ziran/mesh/login";
import type { FileReader, FileWriter } from "ziran/files/workspace";
import type { PhotoDownload } from "./attachments";

/** The most the picture decoder takes at once. */
const keptPiece = 32768;

export type PhotoState = "fetching" | "decoding" | "ready" | "failed";

export interface DiaryPhoto {
  frame: () => boolean;
  status: () => PhotoState;
  source: () => ImageHandle | undefined;
  close: () => void;
}

export interface PhotoAccess {
  /** The host keeps Diary from the account for now; what is under way ends. */
  paused?: () => boolean;
  session: () => BoundSession | undefined;
  authorizeBlob: (
    namespace: "entity" | "inbe",
    address: string,
    action?: "store" | "trash" | "restore"
  ) => BlobReadAuthorizationOperation | undefined;
}

export function startDiaryPhoto(
  plan: PhotoDownload,
  access: PhotoAccess | undefined,
  current: () => boolean,
  edge = 0
): DiaryPhoto | undefined {
  const replica = plan.replica;
  const local = replica !== undefined || plan.file !== undefined;
  if (!current() || (!local && (access === undefined || !plan.chunks.length))) {
    return undefined;
  }
  const image = beginImage(
    plan.type,
    plan.size,
    plan.hash,
    local ? "record" : "sealed",
    edge
  );
  if (image === undefined) {
    return undefined;
  }
  const target = image;
  let bound: BoundSession | undefined;
  let authorization: BlobReadAuthorizationOperation | undefined;
  let state: PhotoState = "fetching";
  let index = 0,
    transfer = 0,
    size = 0,
    receiving = false;
  const sealed = plan.sealed;
  let reader: FileReader | undefined;
  let writer: FileWriter | undefined;
  let written = false;
  let looked = -1; // the last part that was looked for on this device

  function close() {
    reader?.close();
    reader = undefined;
    writer?.abort();
    writer = undefined;
    authorization?.cancel();
    authorization = undefined;
    if (transfer) {
      cancel(transfer);
      transfer = 0;
    }
    cancelImage(target);
    state = "failed";
  }

  function failed(): boolean {
    close();
    return true;
  }

  // A kept part that is not the picture must not come back at the next attempt.
  function damaged(): boolean {
    for (const chunk of plan.chunks) {
      sealed?.remove(chunk.address);
    }
    return failed();
  }

  function keep(bytes: number[], last: boolean) {
    try {
      writer?.write(bytes);
      if (last) {
        writer?.finish();
        written = written || writer !== undefined;
        writer = undefined;
      }
    } catch {
      // No room for it; the picture is shown all the same.
      writer?.abort();
      writer = undefined;
    }
  }

  // One read a frame: a preview is there at once and a large photo stops no touch.
  function readKept(file: FileReader, length: number): boolean {
    let bytes: number[];
    try {
      bytes = file.read(size, keptPiece);
    } catch {
      return damaged();
    }
    if (bytes.length === 0 || !appendImage(target, bytes)) {
      return damaged();
    }
    size += bytes.length;
    if (size === length) {
      file.close();
      reader = undefined;
      size = 0;
      index++;
      return index === plan.chunks.length && finish();
    }
    return false;
  }

  function finish(): boolean {
    if (written) {
      sealed?.kept();
    }
    if (!finishImage(target)) {
      return damaged();
    }
    state = "decoding";
    return true;
  }

  function frame(): boolean {
    if (state === "failed") {
      return false;
    }
    if (!current()) {
      return failed();
    }
    if (state === "decoding") {
      const status = pollImage(target);
      if (status === "pending") {
        return false;
      }
      if (status === "failed") {
        return damaged();
      }
      state = "ready";
      return true;
    }
    if (state !== "fetching") {
      return false;
    }
    if (plan.file !== undefined) {
      return appendImageFile(target, plan.file) ? finish() : failed();
    }
    if (replica !== undefined) {
      for (let part = 0; part < 32 && index < replica.count; part++) {
        const bytes = replica.part(index++);
        if (bytes === undefined || !appendRecordImage(target, bytes)) {
          return failed();
        }
      }
      return index === replica.count ? finish() : false;
    }
    const chunk = plan.chunks[index];
    if (reader !== undefined) {
      return readKept(reader, chunk.size);
    }
    if (looked !== index) {
      looked = index;
      const file = sealed?.open(chunk.address, chunk.size);
      if (file !== undefined) {
        reader = file;
        return beginChunk(target, chunk) ? readKept(file, chunk.size) : failed();
      }
    }
    if (access?.paused?.() === true) {
      return failed();
    }
    const active = access?.session();
    if (active === undefined) {
      return false;
    }
    if (
      bound !== undefined &&
      (active.origin !== bound.origin || active.accountId !== bound.accountId)
    ) {
      return failed();
    }
    if (transfer === 0) {
      const operation = authorization ?? access?.authorizeBlob(plan.app, chunk.address);
      if (operation === undefined) {
        return failed();
      }
      bound = active;
      authorization = operation;
      const prepared = operation.poll();
      if (prepared.state === "pending") {
        return false;
      }
      authorization = undefined;
      // Account sync signs as Inbe for both blob namespaces.
      if (
        prepared.state !== "ready" ||
        prepared.scope.origin !== active.origin ||
        prepared.scope.accountId !== active.accountId ||
        prepared.scope.appId !== "inbe"
      ) {
        return failed();
      }
      const request = startBytes({
        url: prepared.url,
        headers: prepared.headers,
        timeout: 45000,
        maxBytes: chunk.size
      });
      if (request.state !== "started") {
        return failed();
      }
      transfer = request.id;
      return false;
    }
    if (!receiving) {
      const reply = pollBytes(transfer);
      if (reply.state === "pending") {
        return false;
      }
      if (
        reply.state !== "bytes" ||
        reply.status !== 200 ||
        reply.length !== chunk.size ||
        !beginChunk(target, chunk)
      ) {
        return failed();
      }
      receiving = true;
      writer = sealed?.create(chunk.address, chunk.size);
    }
    for (let part = 0; part < 4; part++) {
      const reply = readBytes(transfer);
      if (
        reply.state !== "chunk" ||
        reply.bytes.length > chunk.size - size ||
        !appendImage(target, reply.bytes)
      ) {
        return failed();
      }
      keep(reply.bytes, reply.last && size + reply.bytes.length === chunk.size);
      size += reply.bytes.length;
      if (reply.last) {
        if (size !== chunk.size) {
          return failed();
        }
        index++;
        transfer = size = 0;
        receiving = false;
        if (index === plan.chunks.length) {
          return finish();
        }
        break;
      }
    }
    return false;
  }

  function source(): ImageHandle | undefined {
    return state === "decoding" || state === "ready" ? target : undefined;
  }

  return { frame, status: () => state, source, close };
}
