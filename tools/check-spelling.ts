// The agreement to the spelling check: asked for, withdrawn and asked for again.
// Nothing is sent: the open account has no session. Run:
//   ../../ziran/ziran/tools/private-app ../../ziran/ziran/ziran run tools/check-spelling.ts
import { print } from "ziran";
import {
  agreeSpelling,
  allowSpelling,
  cancelSpelling,
  checkSpelling,
  spellingAccount,
  spellingAgreed,
  spellingDialog,
  spellingFrame,
  spellingOffered,
  spellingStatus
} from "../spelling";

const files: Record<string, string> = {};
const written = { done: () => true, failed: () => false, conflict: () => false };
let settled = true,
  broken = false;
const account = {
  keys: { accountId: "a".repeat(64), publicKey: "", privateKey: "" },
  storage: {
    ready: () => true,
    failed: () => false,
    read: (name: string) =>
      files[name] === undefined
        ? { ok: true, missing: true, text: "" }
        : { ok: true, missing: false, text: files[name] },
    write: (name: string, text: string) => {
      files[name] = text;
      return written;
    },
    remove: (name: string) => ({
      done: () => {
        if (settled) {
          delete files[name];
        }
        return settled;
      },
      failed: () => broken,
      conflict: () => false
    }),
    writeIf: () => undefined,
    removeIf: () => undefined
  },
  session: () => undefined,
  current: () => true
};

function check(value: boolean, message: string) {
  if (!value) {
    throw new Error(message);
  }
}
const asks = () => spellingDialog.value;
const agreed = () => spellingAgreed.value;
const status = () => spellingStatus.value;
const tap = () =>
  checkSpelling(
    () => "An entri",
    () => true
  );

export function main() {
  check(!spellingOffered.value, "no account, no switch");
  spellingAccount(account);
  check(spellingOffered.value && !agreed(), "nobody agreed yet");
  tap();
  check(asks(), "the first check asks");
  cancelSpelling();
  check(!agreed(), "declining stores nothing");

  tap();
  check(asks() && !agreed(), "the next spelling check asks again");
  agreeSpelling();
  spellingFrame();
  check(agreed() && !asks(), "the first accepted check saves consent");
  check(status() === "diary_spelling_error", "the check requires a session");
  cancelSpelling();
  spellingAccount(undefined);
  spellingAccount(account);
  tap();
  check(!asks(), "a later check does not ask");
  // It reached the sending step, which stops without a session.
  check(status() === "diary_spelling_error", "and goes on: " + status());

  cancelSpelling();
  broken = true;
  allowSpelling(false);
  spellingFrame();
  check(agreed() && status() === "diary_spelling_error", "a failed removal shows");
  broken = false;

  settled = false;
  allowSpelling(false);
  check(!agreed(), "withdrawn");
  tap();
  check(asks(), "counts before the storage has settled");
  cancelSpelling();
  settled = true;
  spellingFrame();
  tap();
  check(asks(), "the next check asks again");
  cancelSpelling();
  spellingAccount(undefined);
  spellingAccount(account);
  check(!agreed(), "also after a new start");
  print("PASS spelling agreement");
}
