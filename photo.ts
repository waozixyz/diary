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
import type { PhotoDownload } from "./attachments";

export type PhotoState = "fetching" | "decoding" | "ready" | "failed";

export interface DiaryPhoto {
  frame: () => boolean;
  status: () => PhotoState;
  source: () => ImageHandle | undefined;
  close: () => void;
}

export interface PhotoAccess {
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

  function close() {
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

  function finish(): boolean {
    if (!finishImage(target)) {
      return failed();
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
        return failed();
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
    const chunk = plan.chunks[index];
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
