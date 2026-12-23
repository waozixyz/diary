import { parseJson, signal } from "ziran";
import { start, poll, cancel } from "ziran/http/text";
import { isObject } from "ziran/json/json";
import { startAccountRequest } from "ziran/mesh/account-request";
import type { AccountRequestOperation } from "ziran/mesh/account-request";
import type { AccountKeys } from "ziran/mesh/keys";
import type { BoundSession } from "ziran/mesh/login";
import { sign } from "ziran/mldsa44/keys";
import type { DocumentStorage, DocumentWrite } from "ziran/storage/documents";
import { byteLength } from "ziran/text/utf8";
import { now } from "ziran/time/time";

export const spellingOrigin = "https://api.waozi.xyz";
const agreement = "diary-spelling-v1@api.waozi.xyz";
const mark = "\ufffc";

// Keep image captions, local paths and photo hashes off the wire. Mask the
// whole image line, including incomplete Markdown still being composed.
export function maskPhotos(source: string) {
  const lines = source.split("\n");
  const photos: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes("![") || lines[i].includes(mark)) {
      photos.push(lines[i]);
      lines[i] = mark;
    }
  }
  const masked = lines.join("\n");
  function restore(value: string): string | undefined {
    const result = value.split("\n");
    if (result.length !== lines.length) {
      return undefined;
    }
    let photo = 0;
    for (let i = 0; i < result.length; i++) {
      if (lines[i] === mark) {
        if (result[i] !== mark) {
          return undefined;
        }
        result[i] = photos[photo++];
      } else if (result[i].includes(mark) || result[i].includes("![")) {
        return undefined;
      }
    }
    return result.join("\n");
  }
  return { masked, restore };
}

interface Account {
  keys: AccountKeys;
  storage: DocumentStorage;
  session: () => BoundSession | undefined;
  current: () => boolean;
}

interface Check {
  source: string;
  read: () => string;
  apply: (corrected: string) => boolean;
}

let account: Account | undefined;
let pending: Check | undefined;
let write: DocumentWrite | undefined;
let withdrawal: DocumentWrite | undefined;
let request: AccountRequestOperation | undefined;
let restore: ((value: string) => string | undefined) | undefined;
export const spellingDialog = signal(false);
export const spellingStatus = signal("");
export const spellingBusy = signal(false);
/** An account that could check spelling is open, and whether it agreed. */
export const spellingOffered = signal(false);
export const spellingAgreed = signal(false);

export function cancelSpelling() {
  request?.cancel();
  request = undefined;
  pending = undefined;
  write = undefined;
  restore = undefined;
  spellingDialog.value = false;
  spellingStatus.value = "";
  spellingBusy.value = false;
}

export function spellingAccount(value: Account | undefined) {
  cancelSpelling();
  account = value;
  withdrawal = undefined;
  spellingOffered.value = value !== undefined;
  spellingAgreed.value = value !== undefined && agreed(value);
}

function finish(message: string) {
  request = undefined;
  cancelSpelling();
  spellingStatus.value = message;
}

function consentKey(a: Account) {
  return "spelling-consent." + a.keys.accountId;
}

function agreed(a: Account) {
  // A read may still find the old agreement until its removal has settled.
  if (withdrawal !== undefined) {
    return false;
  }
  const stored = a.storage.read(consentKey(a));
  return stored.ok && !stored.missing && stored.text === agreement;
}

/** Asks for the agreement before any check, or withdraws it. */
export function allowSpelling(allowed: boolean) {
  const a = account;
  if (!a || !a.current() || account !== a || allowed === spellingAgreed.value) {
    return;
  }
  cancelSpelling();
  if (allowed) {
    spellingDialog.value = true;
    return;
  }
  withdrawal = a.storage.remove(consentKey(a));
  if (withdrawal) {
    spellingAgreed.value = false;
  } else {
    finish("diary_spelling_error");
  }
}

function send() {
  const a = account,
    check = pending;
  if (
    !a ||
    !check ||
    !a.current() ||
    account !== a ||
    pending !== check ||
    check.read() !== check.source
  ) {
    cancelSpelling();
    return;
  }
  const session = a.session();
  if (
    !session ||
    session.origin !== spellingOrigin ||
    session.accountId !== a.keys.accountId
  ) {
    finish("diary_spelling_error");
    return;
  }
  const input = maskPhotos(check.source);
  if (!input.masked.split(mark).join("").trim()) {
    finish("diary_spelling_empty");
    return;
  }
  if (byteLength(input.masked) > 8192) {
    finish("diary_spelling_too_long");
    return;
  }
  restore = input.restore;
  spellingBusy.value = true;
  request = startAccountRequest(
    {
      origin: spellingOrigin,
      identity: {
        accountId: a.keys.accountId,
        publicKey: a.keys.publicKey,
        clientId: session.clientId,
        restore: false
      },
      session,
      sign: (message) => {
        const signed = sign(a.keys.privateKey, message);
        return signed.ok ? signed.signature : undefined;
      },
      now,
      timeout: 75000,
      maxBytes: 65536
    },
    {
      method: "POST",
      path: "/api/v1/chat/spelling",
      body: JSON.stringify({ text: input.masked })
    },
    { start, poll, cancel }
  );
}

export function checkSpelling(
  read: () => string,
  apply: (corrected: string) => boolean
) {
  if (spellingBusy.value || spellingDialog.value) {
    return;
  }
  spellingStatus.value = "";
  const a = account;
  if (!a || !a.current() || account !== a) {
    finish("diary_spelling_account");
    return;
  }
  pending = { source: read(), read, apply };
  spellingAgreed.value = agreed(a);
  if (spellingAgreed.value) {
    send();
  } else {
    spellingDialog.value = true;
  }
}

export function agreeSpelling() {
  const a = account;
  if (!spellingDialog.value || !a || !a.current() || account !== a) {
    return;
  }
  spellingDialog.value = false;
  spellingBusy.value = true;
  write = a.storage.write(consentKey(a), agreement);
  if (!write) {
    finish("diary_spelling_error");
  }
}

/** spellingFrame() waits for a saved agreement or a reply. */
export function spellingWaiting(): boolean {
  return write !== undefined || withdrawal !== undefined || request !== undefined;
}

export function spellingFrame(): boolean {
  if (withdrawal) {
    if (withdrawal.failed() || withdrawal.conflict()) {
      withdrawal = undefined;
      spellingAgreed.value = account !== undefined && agreed(account);
      finish("diary_spelling_error");
      return true;
    }
    if (!withdrawal.done()) {
      return false;
    }
    withdrawal = undefined;
  }
  if (write) {
    if (write.failed() || write.conflict()) {
      finish("diary_spelling_error");
    } else if (write.done()) {
      write = undefined;
      spellingAgreed.value = true;
      // Without an entry waiting, the agreement came from the settings.
      send();
    } else {
      return false;
    }
    return true;
  }
  if (!request || !pending || !restore) {
    return false;
  }
  const check = pending;
  const result = request.poll();
  if (result.state === "pending") {
    return false;
  }
  if (result.state !== "ready" || result.status !== 200) {
    finish(
      result.state === "error" && result.status === 429
        ? "diary_spelling_limit"
        : "diary_spelling_error"
    );
    return true;
  }
  const body = parseJson(result.body);
  const corrected =
    body.ok && isObject(body.value) && typeof body.value.text === "string"
      ? restore(body.value.text)
      : undefined;
  if (!corrected || !corrected.trim()) {
    finish("diary_spelling_error");
  } else if (check.read() !== check.source) {
    finish("");
  } else if (corrected === check.source) {
    finish("diary_spelling_none");
  } else {
    finish("");
    if (!check.apply(corrected)) {
      finish("diary_spelling_error");
    }
  }
  return true;
}
