// One headless Diary with a synthetic account, real storage, login and signed sync.
// Driven only inside the network-isolated check-photo-sync.py.
import { print, randomId } from "ziran";
import { documents } from "ziran/storage/documents";
import type { DocumentStorage, DocumentWrite } from "ziran/storage/documents";
import * as provider from "ziran/mldsa44/keys";
import { createKeys } from "ziran/mesh/keys";
import type { AccountKeys } from "ziran/mesh/keys";
import { digestSha256 } from "ziran/crypto/sha256";
import { encodeHex } from "ziran/bytes/hex";
import { executeBinary } from "ziran/http/text";
import { openEntityChunk } from "waozi/entity/encryption";
import { decodeHex } from "ziran/bytes/hex";
import { accountSync } from "waozi/entity/inbe-sync";
import type { AccountSync } from "waozi/entity/inbe-sync";
import { acceptsDiary, diaryAccount } from "../account";
import type { DiaryJournal, DiaryWrite } from "../account";
import type { PhotoAccess } from "../photo";
import type { NewPhoto } from "../adding";
import { photoFiles } from "../photo-files";
import { diaryInk } from "../handwriting";
import { diaryDayEntry, withoutDiaryPhoto } from "../records";
import { startPhotoUploads } from "../uploads";
import { fileLibrary } from "ziran/files/workspace";
import { sha256 } from "ziran/crypto/sha256";

function check(value: boolean, label: string): void {
  if (!value) {
    throw new Error(label);
  }
}

function written(write: DocumentWrite | undefined): void {
  check(write !== undefined, "write accepted");
  const deadline = Date.now() + 10000;
  while (write !== undefined && !write.done()) {
    check(!write.failed() && !write.conflict() && Date.now() < deadline, "saved");
  }
}

function settled(result: DiaryWrite): void {
  let status: string = "pending";
  const deadline = Date.now() + 10000;
  while (status === "pending" && Date.now() < deadline) {
    status =
      typeof result === "string" ? (result as string) : (result as () => string)();
  }
  check(status === "ok", "journal write " + status);
}

/** Writes bytes made from a seed into the journal's own photo folder. */
export function picture(folder: string, seed: number, size: number): string {
  const bytes: number[] = [];
  for (let i = 0; i < size; i++) {
    bytes.push((i * seed + (i >> 8) * 3 + seed) & 255);
  }
  const hash = encodeHex(digestSha256(bytes) ?? []);
  const files = fileLibrary(folder);
  const writer = files.create(hash + ".jpg", size);
  for (let i = 0; i < size; i += 65536) {
    writer.write(bytes.slice(i, i + 65536));
  }
  writer.finish();
  files.close();
  return hash + ".jpg";
}

function dayText(journal: DiaryJournal, day: number): string {
  const saved = journal.day(day);
  const entry = saved.document === "" ? undefined : diaryDayEntry(saved.document, day);
  return entry === undefined ? "" : entry.text;
}

export function main(): void {
  const storage: DocumentStorage = documents("diary-photo-sync-test");
  const deadline = Date.now() + 25000;
  while (!storage.ready()) {
    check(!storage.failed() && Date.now() < deadline, "storage ready");
  }
  const read = storage.read("control.json");
  check(read.ok && !read.missing, "control");
  const control = JSON.parse(read.ok ? read.text : "{}");
  if (control.mode === "init") {
    const generated = createKeys(provider);
    check(generated.ok, "dummy account");
    if (generated.ok) {
      written(storage.write("fixture-keys.json", JSON.stringify(generated.keys)));
    }
    return;
  }
  const stored = storage.read("fixture-keys.json");
  check(stored.ok && !stored.missing, "synthetic keys");
  const keys = JSON.parse(stored.ok ? stored.text : "{}") as AccountKeys;
  const scope = { owner: keys.accountId, node: control.origin };
  const journal = diaryAccount(storage, scope, keys.privateKey);
  journal.read();
  const day: number = control.day;
  const folder = "diary-" + sha256(scope.owner + "\n" + scope.node).slice(0, 40);
  if (control.mode === "add") {
    check(journal.photoRoot() !== undefined, "a folder for photos");
    const size: number = control.size ?? 300000;
    const photo = picture(folder, control.seed, size);
    const preview = picture(folder, control.seed + 1, 9000);
    const items: NewPhoto[] = [
      {
        photo: { file: photo, width: 640, height: 480, bytes: size },
        preview: { file: preview, width: 64, height: 48, bytes: 9000 }
      }
    ];
    const added = journal.addPhotos(day, items);
    settled(added.result);
    const before = journal.day(day).document;
    const text = dayText(journal, day);
    settled(
      journal.save(
        day,
        before,
        text + (text ? "\n" : "") + "![](" + added.embeds[0] + ")"
      )
    );
  }
  if (control.mode === "remove") {
    // The first photo of the entry leaves it, like the button in the viewer.
    const text = dayText(journal, day);
    const hash = text.slice(text.indexOf("photos/") + 18, text.indexOf("photos/") + 82);
    const embed = "photos/" + text.slice(text.indexOf("photos/") + 7).split(")")[0];
    settled(
      journal.save(day, journal.day(day).document, withoutDiaryPhoto(text, embed))
    );
    settled(journal.removePhoto(hash));
  }
  if (control.mode === "name") {
    // An entry shows a photo of the account again, without its file.
    const before = journal.day(day).document;
    const text = dayText(journal, day);
    settled(journal.save(day, before, text + (text ? "\n" : "") + control.text));
  }
  if (control.mode === "append") {
    const text = dayText(journal, day);
    settled(
      journal.save(
        day,
        journal.day(day).document,
        text + (text ? "\n" : "") + control.text
      )
    );
  }
  if (control.mode === "draw") {
    const before = journal.day(day).document;
    const drawings = diaryInk(before).concat([
      { width: 100, height: 100, paths: [control.path] }
    ]);
    settled(journal.save(day, before, dayText(journal, day), drawings));
  }
  if (control.mode === "write") {
    for (const text of control.texts as string[]) {
      settled(journal.save(day, journal.day(day).document, text));
    }
  }
  let full = false,
    failures = 0,
    syncs = 0,
    sent = 0;
  if (control.mode === "sync") {
    const access: PhotoAccess = {
      session: () => sync.session(),
      authorizeBlob: (namespace, address, action) => {
        sent++;
        return sync.authorizeBlob(namespace, address, action);
      }
    };
    const sync: AccountSync = accountSync(
      control.origin,
      keys,
      storage,
      journal.store,
      () => true,
      (failure) => {
        if (failure) {
          failures++;
        } else {
          syncs++;
        }
      },
      { accepts: acceptsDiary, open: journal.openRecord, seal: journal.sealRecord }
    );
    const uploads = startPhotoUploads(
      journal.uploads,
      access,
      () => sync.request(),
      () => {
        full = true;
      }
    );
    const until = Date.now() + control.wait;
    while (Date.now() < until) {
      sync.frame();
      uploads.frame();
      if (control.interrupt === true && sent === 2) {
        break;
      }
      const left = journal.store.uploads(1);
      if (
        syncs > 0 &&
        (full || uploads.due() === Infinity) &&
        left.writes.length === 0
      ) {
        break;
      }
    }
    // Whoever only reads needs a session for the pictures below.
    if (control.fetch === true) {
      const text = dayText(journal, day);
      const photos: string[] = [];
      for (const item of journal.dayPhotos(day, text)) {
        for (const preview of [false, true]) {
          const plan = journal.photoDownload(item.destination, preview);
          check(
            plan !== undefined && plan.file === undefined && plan.chunks.length === 1,
            "a photo of another device is fetched " + JSON.stringify(plan ?? item)
          );
          if (plan === undefined) {
            return;
          }
          const operation = sync.authorizeBlob("entity", plan.chunks[0].address);
          let ready = operation?.poll();
          while (ready?.state === "pending" && Date.now() < deadline) {
            ready = operation?.poll();
          }
          check(ready?.state === "ready", "read authorized");
          if (ready?.state !== "ready") {
            return;
          }
          const reply = executeBinary({
            url: ready.url,
            method: "GET",
            headers: ready.headers,
            body: [],
            timeout: 10000,
            maxBytes: plan.chunks[0].size
          });
          check(reply.state === "done" && reply.status === 200, "blob fetched");
          const opened =
            reply.state === "done"
              ? openEntityChunk(
                  decodeHex(keys.privateKey) ?? [],
                  "photos",
                  plan.hash,
                  0,
                  reply.bytes
                )
              : undefined;
          check(
            opened !== undefined && encodeHex(digestSha256(opened) ?? []) === plan.hash,
            "the blob opens to the photo"
          );
          if (control.keep > photos.length && reply.state === "done") {
            // Stays on this device as after looking at it.
            const chunk = plan.chunks[0];
            const kept = plan.sealed?.create(chunk.address, chunk.size);
            for (let i = 0; i < reply.bytes.length; i += 65536) {
              kept?.write(reply.bytes.slice(i, i + 65536));
            }
            kept?.finish();
          }
          photos.push(plan.hash);
        }
      }
      written(storage.write("fetched.json", JSON.stringify(photos)));
    }
    uploads.stop();
    sync.stop();
  }
  const text = dayText(journal, day);
  const kept = photoFiles(scope.owner, scope.node);
  written(
    storage.write(
      "result.json",
      JSON.stringify({
        text,
        photos: journal.dayPhotos(day, text).map((item) => item.hash),
        drawings: diaryInk(journal.day(day).document).map((ink) => ink.paths[0]),
        waiting: journal.uploads.photosWaiting(),
        trashed: journal.trashedPhotos(),
        folder: kept.root(),
        full,
        failures,
        syncs,
        sent,
        run: randomId()
      })
    )
  );
  kept.close();
  journal.release();
  print("PASS Diary device " + control.mode);
}
