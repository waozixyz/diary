// The Diary that Breeze embeds: a signed-in synthetic account, real storage and signed
// sync. It does what the driver writes into command.json, one after another. Driven only
// on the private display of check-sync-pause.py and check-signed-in.py.
import { close, parseJson, print } from "ziran";
import { isObject } from "ziran/json/json";
import type { AccountKeys } from "ziran/mesh/keys";
import { writeRecovery } from "ziran/mesh/recovery";
import { documents } from "ziran/storage/documents";
import type { DocumentStorage, DocumentWrite } from "ziran/storage/documents";
import { today } from "ziran/time/time";
import { sha256 } from "ziran/crypto/sha256";
import { create } from "ziran/zip/zip";
import { profileStore } from "waozi/entity/profile";
import { createDiaryBackup } from "../backup-jobs";
import { createEmbeddedDiary, EmbeddedDiary } from "../embedded";
import { diaryDayEntry } from "../records";
import { picture } from "./check-photo-sync";
import { diaryDayDate, diaryDaySaved, edit, saveDiaryDay } from "../view";

function written(write: DocumentWrite | undefined): void {
  while (write === undefined || !write.done()) {
    if (write === undefined || write.failed() || write.conflict())
      throw new Error("write");
  }
}

function read(storage: DocumentStorage, name: string): string {
  const found = storage.read(name);
  return found.ok ? found.text : "";
}

/** What Entity leaves behind after a login: the key and a profile with its node. */
function signIn(keys: AccountKeys, node: string): void {
  const entity = documents("entity");
  while (!entity.ready()) if (entity.failed()) throw new Error("entity");
  const key = writeRecovery({ keys, context: "" });
  if (key === undefined) throw new Error("key");
  written(entity.write("account.key", key));
  const profile = profileStore(entity, keys.accountId).update((value) => {
    value.nodes = [node];
    value.preferred = 0;
    return true;
  });
  if (!profile.ok) throw new Error(profile.error);
  written(profile.write);
}

const storage = documents("diary-photo-sync-test");
while (!storage.ready()) if (storage.failed()) throw new Error("storage");
const control = JSON.parse(read(storage, "control.json"));
const keys = JSON.parse(read(storage, "fixture-keys.json")) as AccountKeys;
const signingIn = control.mode === "sign-in";
if (signingIn) signIn(keys, control.origin);

const scope = { owner: keys.accountId, node: control.origin };
let enabled: boolean = control.enabled === true;
const session = signingIn
  ? undefined
  : createEmbeddedDiary(
      () => scope,
      () => {},
      () => enabled
    );

function source() {
  const found = session?.diary.backup();
  if (found === undefined) throw new Error("no journal");
  return found;
}

function result(): Record<string, unknown> {
  const { journal, access } = source();
  const document = journal.day(today()).document;
  const text = document === "" ? "" : (diaryDayEntry(document, today())?.text ?? "?");
  return {
    text,
    photos: journal.dayPhotos(today(), text).map((item) => item.hash),
    waiting: journal.uploads.photosWaiting(),
    writes: journal.store.uploads(100).writes.length,
    session: access?.session() !== undefined
  };
}

type Work = () => Record<string, unknown> | undefined;

/** Answers once the command is done; the window goes on meanwhile. */
function work(command: Record<string, unknown>): Work {
  if (command.do === "enable") enabled = command.value === true;
  if (command.do === "write") {
    edit(String(command.text));
    saveDiaryDay();
    return () => (diaryDaySaved() ? result() : undefined);
  }
  if (command.do === "photo") {
    const folder = "diary-" + sha256(scope.owner + "\n" + scope.node).slice(0, 40);
    const bytes = Number(command.size);
    const added = source().journal.addPhotos(today(), [
      {
        photo: { file: picture(folder, 7, bytes), width: 640, height: 480, bytes },
        preview: { file: picture(folder, 8, 9000), width: 64, height: 48, bytes: 9000 }
      }
    ]);
    return () => {
      const status =
        typeof added.result === "string"
          ? (added.result as string)
          : (added.result as () => string)();
      if (status === "pending") return undefined;
      if (status !== "ok") throw new Error("photo " + status);
      return work({ do: "write", text: "![](" + added.embeds[0] + ")" })();
    };
  }
  if (command.do === "export") {
    const zip = create(control.root, String(command.file), { maxBytes: 100000000 });
    const job = createDiaryBackup(source()).write(zip, "diary/", true);
    const started = Date.now();
    return () => {
      const state = job.step();
      if (state === "working") return undefined;
      zip.close();
      return { state, ...job.progress, time: Date.now() - started };
    };
  }
  return result;
}

let last = 0;
let working: Work | undefined;

function frame(time: number) {
  if (session === undefined) {
    print("PASS signed in");
    close();
    return false;
  }
  const changed = session.frame();
  if (diaryDayDate() === today()) {
    const parsed = parseJson(read(storage, "command.json"));
    const command = parsed.value;
    if (working === undefined && isObject(command) && command.id !== last) {
      last = Number(command.id);
      if (command.do === "stop") {
        close();
        return false;
      }
      working = work(command);
    }
    const answer = working?.();
    if (answer !== undefined) {
      working = undefined;
      // How long the app itself would sleep now, without this test.
      const sleep = Math.min(session.due() - Date.now(), 1000000);
      written(
        storage.write("result.json", JSON.stringify({ id: last, sleep, ...answer }))
      );
    }
  }
  return changed || working !== undefined || { nextFrame: time + 15 };
}

export default (
  <window title="Diary sync check" w={400} h={700}>
    <main className="mui mui-light diary" onFrame={frame}>
      {session === undefined ? undefined : (
        <EmbeddedDiary session={session} locale={() => 0} />
      )}
    </main>
  </window>
);
