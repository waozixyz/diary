// The open day's draft record: ziran run tools/check-draft.ts
import { print } from "ziran";
import type { DocumentStorage, DocumentVersion } from "ziran/storage/documents";
import { diaryAccount } from "../account";
import {
  decodeDiaryDraft,
  diaryTextHash,
  encodeDiaryDraft,
  recoveredDiaryText,
  storedDiaryText
} from "../drafts";

function expect(condition: boolean, message: string): void {
  if (!condition) {
    throw message;
  }
}

// Every write completes at once; `files` is what a device would hold.
function memoryStorage(files: Record<string, string>): DocumentStorage {
  const done = { done: () => true, failed: () => false, conflict: () => false };
  const matches = (name: string, expected: DocumentVersion) =>
    expected.missing === true ? files[name] === undefined : files[name] === expected.text;
  return {
    ready: () => true,
    failed: () => false,
    read: (name) =>
      files[name] === undefined
        ? { ok: true, missing: true, text: "" }
        : { ok: true, missing: false, text: files[name] },
    write: (name, text) => {
      files[name] = text;
      return done;
    },
    remove: (name) => {
      delete files[name];
      return done;
    },
    writeIf: (name, text, expected) => {
      if (!matches(name, expected)) {
        return { done: () => false, failed: () => false, conflict: () => true };
      }
      files[name] = text;
      return done;
    },
    removeIf: (name, expected) => {
      if (!matches(name, expected)) {
        return { done: () => false, failed: () => false, conflict: () => true };
      }
      delete files[name];
      return done;
    }
  };
}

function recoveryChecks() {
  const day = 20261222;
  const own = "Morning walk";
  const draft = { date: day, text: own + " and then tea", known: [diaryTextHash(own)] };
  expect(recoveredDiaryText(draft, own) === draft.text, "draft newer than this device's version wins");
  expect(recoveredDiaryText(draft, "") === draft.text, "draft of a day without a version");
  expect(recoveredDiaryText(draft, draft.text) === undefined, "version already holds the draft");
  const synced = "Written on the tablet";
  expect(
    recoveredDiaryText(draft, synced) === synced + "\n\n" + draft.text,
    "a version synced since the draft began keeps both texts"
  );
  const emptied = { date: day, text: "", known: [diaryTextHash(own)] };
  expect(recoveredDiaryText(emptied, own) === "", "an emptied day stays empty");
  expect(recoveredDiaryText(emptied, synced) === undefined, "emptying never removes a synced text");
  const longer = draft.text + " at home";
  expect(recoveredDiaryText(draft, longer) === undefined, "a longer version already holds the draft");
  expect(
    recoveredDiaryText(draft, "Before\n" + draft.text + "\nAfter") === undefined,
    "a version holds the draft in its middle"
  );
  expect(
    recoveredDiaryText({ date: day, text: longer, known: [] }, draft.text) === longer,
    "a draft that holds the whole version replaces it"
  );
  const decoded = decodeDiaryDraft(encodeDiaryDraft(draft));
  expect(
    decoded !== undefined &&
      decoded.date === day &&
      decoded.text === draft.text &&
      decoded.known.length === 1 &&
      decoded.known[0] === draft.known[0],
    "draft round trip"
  );
  expect(decodeDiaryDraft('{"version":1,"date":1,"text":"x"}') === undefined, "reject draft without known");
  expect(decodeDiaryDraft('{"version":2,"date":1,"text":"x","known":[]}') === undefined, "reject other version");
  expect(decodeDiaryDraft("{") === undefined, "reject damaged draft");
  expect(storedDiaryText("", day) === "", "missing day reads as empty");
}

function accountChecks() {
  const files: Record<string, string> = {};
  const storage = memoryStorage(files);
  const alice = diaryAccount(storage, { owner: "alice", node: "local:breeze" });
  const bob = diaryAccount(storage, { owner: "bob", node: "local:breeze" });
  const day = 20261222;
  expect(alice.save(day, "", "Kept version") === "ok", "save a version");
  const draft = { date: day, text: "Kept version, typed on", known: [diaryTextHash("Kept version")] };
  expect(alice.writeDraft(draft) === "ok", "write draft");
  expect(alice.draft()?.text === draft.text, "read draft back");
  expect(bob.draft() === undefined, "a draft belongs to its account");
  const replaced = { date: day, text: "Replaced", known: draft.known };
  expect(alice.writeDraft(replaced) === "ok", "replace draft");
  let drafts = 0;
  for (const name of Object.keys(files)) {
    if (files[name].indexOf("Replaced") >= 0) {
      drafts++;
    }
    expect(files[name].indexOf("typed on") < 0, "replaced draft leaves nothing behind");
  }
  expect(drafts === 1, "one draft document, not part of the outbox");
  expect(alice.removeDraft() === "ok" && alice.draft() === undefined, "remove draft");
  expect(alice.removeDraft() === "ok", "removing a missing draft is fine");
  alice.release();
  expect(alice.draft() === undefined && alice.writeDraft(draft) === "unavailable", "released account");
}

recoveryChecks();
accountChecks();
print("draft checks passed");
