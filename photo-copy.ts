import { decodeHex } from "ziran/bytes/hex";
import { openFiles } from "ziran/crypto/chacha20-poly1305";
import type { FileWriter, Workspace } from "ziran/files/workspace";
import { cancel, pollBytes, readBytes, startBytes } from "ziran/http/text";
import type { BlobReadAuthorizationOperation } from "ziran/mesh/blob";
import { encodeUtf8 } from "ziran/text/utf8";
import type { PhotoDownload } from "./attachments";
import type { PhotoAccess } from "./photo";

/** "missing": the account has it no longer. "offline": it can't be reached now. */
export type CopyState = "working" | "done" | "missing" | "offline";

export interface PhotoCopy {
  /** Works on; call it once per frame. */
  frame: () => CopyState;
  stop: () => void;
}

const signInTime = 10000;
const pieces = 4;
/** At most this many bytes of one picture per call, so a frame stays quick. */
const partsBudget = 256 * 1024;
// Old databases can contain hundreds of 1 KiB hex cells per picture. Budget
// the decoding work too, since the byte cap alone can take several frames.
const partTime = 10;

/** Writes the parts of an older version's database, a bounded number of bytes per
    call. */
export function writeParts(
  writer: FileWriter,
  parts: { count: number; part: (index: number) => string | undefined },
  written?: (bytes: number[]) => void
): { frame: () => "working" | "done" | "failed" } {
  let index = 0;
  return {
    frame() {
      let bytes = 0;
      const started = Date.now();
      while (index < parts.count && bytes < partsBudget) {
        const part = decodeHex(parts.part(index++) ?? "");
        if (part === undefined || part.length === 0) {
          writer.abort();
          return "failed";
        }
        written?.(part);
        writer.write(part);
        bytes += part.length;
        if (Date.now() - started >= partTime) break;
      }
      if (index < parts.count) {
        return "working";
      }
      writer.finish();
      return "done";
    }
  };
}

/** Copies the picture of PLAN into the file NAME of FOLDER: from the journal's records,
    from what was fetched before, or from the account. */
export function copyPhoto(
  plan: PhotoDownload,
  access: PhotoAccess | undefined,
  folder: Workspace,
  name: string
): PhotoCopy {
  const sources: string[] = [];
  const fetched: string[] = [];
  let bypassCache = false;
  const started = Date.now();
  let state: CopyState = "working";
  let records: ReturnType<typeof writeParts> | undefined;
  let authorization: BlobReadAuthorizationOperation | undefined;
  let transfer = 0,
    receiving = false,
    size = 0;
  let writer: FileWriter | undefined;

  function stop() {
    writer?.abort();
    writer = undefined;
    authorization?.cancel();
    authorization = undefined;
    if (transfer !== 0) {
      cancel(transfer);
      transfer = 0;
    }
    for (const file of fetched.splice(0)) {
      try {
        folder.remove(file);
      } catch {
        // It was not finished.
      }
    }
  }

  function end(next: CopyState): CopyState {
    stop();
    state = next;
    return next;
  }

  function open(): CopyState {
    const parts = plan.chunks.map((chunk, index) => ({
      key: decodeHex(chunk.key) ?? [],
      nonce: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      aad: encodeUtf8(chunk.aad),
      source: sources[index]
    }));
    if (openFiles(parts, folder.root() + "/" + name)) return end("done");
    // A same-size damaged part passes the file-size check. Retry once from
    // the account, without removing local files on a failed output write.
    if (!bypassCache && fetched.length < sources.length && access && !access.paused?.()) {
      bypassCache = true;
      stop();
      sources.length = 0;
      return "working";
    }
    return end("missing");
  }

  function request(address: string, limit: number): CopyState {
    const session = access?.session();
    if (session === undefined) {
      return access === undefined || Date.now() - started > signInTime
        ? end("offline")
        : "working";
    }
    authorization = authorization ?? access?.authorizeBlob(plan.app, address);
    const prepared = authorization?.poll();
    if (prepared === undefined || prepared.state === "pending") {
      return prepared === undefined ? end("offline") : "working";
    }
    authorization = undefined;
    // Account sync signs as Inbe for both blob namespaces.
    if (
      prepared.state !== "ready" ||
      prepared.scope.origin !== session.origin ||
      prepared.scope.accountId !== session.accountId ||
      prepared.scope.appId !== "inbe"
    ) {
      return end("offline");
    }
    const reply = startBytes({
      url: prepared.url,
      headers: prepared.headers,
      timeout: 45000,
      maxBytes: limit
    });
    if (reply.state !== "started") {
      return end("offline");
    }
    transfer = reply.id;
    return "working";
  }

  function receive(length: number): CopyState {
    if (!receiving) {
      const reply = pollBytes(transfer);
      if (reply.state === "pending") {
        return "working";
      }
      if (reply.state !== "bytes") {
        transfer = 0;
        return end("offline");
      }
      if (reply.status !== 200 || reply.length !== length) {
        return end("missing");
      }
      receiving = true;
      size = 0;
      const file = name + ".part" + sources.length;
      fetched.push(file);
      writer = folder.create(file, length);
    }
    for (let i = 0; i < pieces; i++) {
      const reply = readBytes(transfer);
      if (reply.state !== "chunk" || size + reply.bytes.length > length) {
        return end("offline");
      }
      writer?.write(reply.bytes);
      size += reply.bytes.length;
      if (reply.last) {
        transfer = 0;
        receiving = false;
        if (size !== length) {
          return end("offline");
        }
        writer?.finish();
        writer = undefined;
        sources.push(folder.root() + "/" + fetched[fetched.length - 1]);
        return "working";
      }
    }
    return "working";
  }

  function advance(): CopyState {
    if (plan.replica !== undefined) {
      records = records ?? writeParts(folder.create(name, plan.size), plan.replica);
      const result = records.frame();
      return result === "failed"
        ? end("missing")
        : result === "done"
          ? end("done")
          : result;
    }
    if (sources.length === plan.chunks.length) {
      return sources.length === 0 ? end("missing") : open();
    }
    const chunk = plan.chunks[sources.length];
    const kept =
      transfer === 0 && !bypassCache ? plan.sealed?.path(chunk.address, chunk.size) : undefined;
    if (kept !== undefined) {
      sources.push(kept);
      return "working";
    }
    if (access?.paused?.() === true) {
      return end("offline");
    }
    return transfer === 0 ? request(chunk.address, chunk.size) : receive(chunk.size);
  }

  return { frame: () => (state === "working" ? advance() : state), stop };
}
