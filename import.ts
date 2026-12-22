import { parseJson } from "ziran";
import { sha256 } from "ziran/crypto/sha256";
import { isObject } from "ziran/json/json";
import type { DocumentStorage } from "ziran/storage/documents";
import { byteLength } from "ziran/text/utf8";
import { diaryImportRows } from "./account";
import type { DiaryImportStatus } from "./account";
import type { DiaryScope } from "./scope";
import type { RemoteWrite } from "ziran/sync/inbox";

export const importEndpoint = "diary.v1.import";
export const importResultEndpoint = "diary.v1.import-result";

interface ImportTarget {
  result: (key: string) => DiaryImportStatus;
  write: (
    key: string,
    rows: RemoteWrite[],
    syncEnabled: boolean
  ) => DiaryImportStatus | (() => DiaryImportStatus);
  close: (status: DiaryImportStatus) => void;
}

interface Attempt {
  key: string;
  scope: string;
  content: string;
  pending: () => DiaryImportStatus;
  status: DiaryImportStatus;
}

export function diaryImporter(
  storage: DocumentStorage,
  target: (scope: DiaryScope) => ImportTarget | undefined
) {
  let attempt: Attempt | undefined;

  function frame(): boolean {
    const active = attempt;
    if (active !== undefined && active.status === "pending") {
      active.status = active.pending();
      return active.status === "pending";
    }
    return false;
  }

  function request(
    endpoint: string,
    scope: DiaryScope,
    text: string
  ): DiaryImportStatus {
    if (text.length * 3 > 256 * 1024 && byteLength(text) > 256 * 1024) {
      return "invalid";
    }
    const parsed = parseJson(text),
      value = parsed.value;
    if (
      !parsed.ok ||
      !isObject(value) ||
      typeof value.id !== "string" ||
      value.id.length === 0 ||
      value.id.length > 128
    ) {
      return "invalid";
    }
    const poll = endpoint === importResultEndpoint;
    const syncEnabled = scope.localUser === undefined && value.syncEnabled !== false;
    if (
      Object.keys(value).length !==
        (poll ? 1 : typeof value.syncEnabled === "boolean" ? 3 : 2) ||
      (!poll &&
        value.syncEnabled !== undefined &&
        (typeof value.syncEnabled !== "boolean" ||
          (scope.localUser !== undefined && value.syncEnabled)))
    ) {
      return "invalid";
    }
    const rows = poll ? [] : diaryImportRows(value.rows, syncEnabled);
    if (rows === undefined) {
      return "invalid";
    }
    const destination = target(scope);
    if (destination === undefined) {
      return "unavailable";
    }
    const key = sha256(value.id),
      name = "import-v1-" + key + ".json";
    const identity = sha256(
      JSON.stringify([scope.owner, scope.node, scope.localUser ?? ""])
    );
    const binding = storage.read(name);
    const before = attempt;
    let status: DiaryImportStatus = "failed";
    if (binding.ok) {
      status = apply(
        destination,
        key,
        name,
        identity,
        binding.missing ? "" : binding.text,
        rows,
        syncEnabled,
        poll
      );
    }
    if (before === attempt) {
      destination.close(status);
    }
    return status;
  }

  function apply(
    destination: ImportTarget,
    key: string,
    name: string,
    identity: string,
    binding: string,
    rows: RemoteWrite[],
    syncEnabled: boolean,
    poll: boolean
  ): DiaryImportStatus {
    const content = identity + ":" + sha256(JSON.stringify([syncEnabled, rows]));
    const active = attempt;
    if (
      binding !== "" &&
      (binding.slice(0, identity.length) !== identity || (!poll && binding !== content))
    ) {
      return poll ? "unavailable" : "conflict";
    }
    if (active !== undefined && active.key === key && active.scope !== identity) {
      return poll ? "unavailable" : "conflict";
    }
    if (
      !poll &&
      active !== undefined &&
      active.key === key &&
      active.content !== content
    ) {
      return "conflict";
    }
    if (active !== undefined && active.key === key && active.status === "pending") {
      return "pending";
    }
    if (binding !== "") {
      const saved = destination.result(key);
      if (saved !== "unavailable") {
        return saved as DiaryImportStatus;
      }
    }
    if (poll) {
      return binding === ""
        ? "unavailable"
        : active !== undefined && active.key === key
          ? active.status
          : "retry";
    }
    if (active !== undefined && active.status === "pending") {
      return "retry";
    }
    // Reserve the ID before starting the scoped CAS. A crash here leaves an
    // exact-scope retry, and a committed CAS carries its own durable receipt.
    const reservation =
      binding === "" ? storage.writeIf(name, content, { missing: true }) : undefined;
    if (binding === "" && reservation === undefined) {
      return "failed";
    }
    let write: (() => DiaryImportStatus) | undefined;
    function pending(): DiaryImportStatus {
      if (reservation !== undefined && write === undefined) {
        if (reservation.failed()) {
          return "failed";
        }
        if (reservation.conflict()) {
          return "retry";
        }
        if (!reservation.done()) {
          return "pending";
        }
      }
      if (write !== undefined) {
        return write();
      }
      const result = destination.write(key, rows, syncEnabled);
      if (typeof result === "string") {
        return result as DiaryImportStatus;
      }
      write = result as () => DiaryImportStatus;
      return "pending";
    }
    attempt = {
      key,
      scope: identity,
      content,
      status: "pending",
      pending: (): DiaryImportStatus => {
        const status = pending();
        if (status !== "pending") {
          destination.close(status as DiaryImportStatus);
        }
        return status as DiaryImportStatus;
      }
    };
    return "pending";
  }

  return {
    frame,
    request,
    pending: () => attempt !== undefined && attempt.status === "pending"
  };
}
