// Exports or imports the Diary of one device of tools/check-backup-sync.py.
import { print } from "ziran";
import type { AccountKeys } from "ziran/mesh/keys";
import { documents } from "ziran/storage/documents";
import { create, open } from "ziran/zip/zip";
import { accountSync } from "waozi/entity/inbe-sync";
import { acceptsDiary, diaryAccount } from "../account";
import { createDiaryBackup } from "../backup-jobs";
import type { BackupJob } from "../backup-jobs";

export function main(): void {
  const storage = documents("diary-photo-sync-test");
  while (!storage.ready()) {
    if (storage.failed()) throw new Error("storage");
  }
  const text = (name: string) => {
    const read = storage.read(name);
    return read.ok ? read.text : "";
  };
  const control = JSON.parse(text("control.json"));
  const keys = JSON.parse(text("fixture-keys.json")) as AccountKeys;
  const journal = diaryAccount(
    storage,
    { owner: keys.accountId, node: control.origin },
    keys.privateKey
  );
  journal.read();
  const sync = accountSync(control.origin, keys, storage, journal.store, () => true, () => {}, {
    accepts: acceptsDiary,
    open: journal.openRecord,
    seal: journal.sealRecord
  });
  sync.request();
  const backup = createDiaryBackup({
    journal,
    access: {
      session: () => sync.session(),
      authorizeBlob: (namespace, address, action) =>
        sync.authorizeBlob(namespace, address, action)
    },
    current: () => true,
    saved: () => true,
    changed: () => journal.reload()
  });
  const started = Date.now();
  let result = {};
  function finish(job: BackupJob, online: boolean) {
    let state = "working";
    while (state === "working" && Date.now() - started < 30000) {
      if (online) sync.frame();
      state = job.step();
    }
    if (state !== "done") throw new Error("ended " + state);
  }
  if (control.mode === "export") {
    const zip = create(control.root, control.file, { maxBytes: 100000000 });
    const job = backup.write(zip, "diary/", true);
    finish(job, true);
    zip.close();
    result = job.progress;
  } else {
    const archive = open(control.root, control.file, { maxBytes: 100000000 });
    const days = backup.read(archive, "diary/");
    if (days === undefined) throw new Error("unreadable");
    const job = backup.add(days, { restore: false, photos: { archive, folder: "diary/" } });
    finish(job, false);
    result = job.added;
  }
  sync.stop();
  const write = storage.write(
    "result.json",
    JSON.stringify({ text: JSON.stringify({ ...result, time: Date.now() - started }) })
  );
  while (write !== undefined && !write.done()) {
    if (write.failed()) throw new Error("result");
  }
  journal.release();
  print("PASS " + control.mode);
}
