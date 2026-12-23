// Exports a made-up Diary into a ZIP and imports it, whole, twice, joined, damaged and
// interrupted: ziran run tools/check-backup.ts
import { print } from "ziran";
import { decodeHex, encodeHex } from "ziran/bytes/hex";
import { digestSha256 } from "ziran/crypto/sha256";
import { workspace } from "ziran/files/workspace";
import type { DocumentStorage, DocumentVersion, DocumentWrite } from "ziran/storage/documents";
import type { RemoteWrite } from "ziran/sync/inbox";
import { encodeUtf8 } from "ziran/text/utf8";
import { create, open } from "ziran/zip/zip";
import { diaryAccount } from "../account";
import type { DiaryJournal, DiaryWrite } from "../account";
import { createDiaryBackup, olderDiaryBackup } from "../backup-jobs";
import type { DiaryBackupAccess, DiaryImport } from "../backup-jobs";
import { diaryChunkPrefix, diaryFilePrefix, writeDiaryDay } from "../changes";
import type { DiaryInk } from "../handwriting";
import { diaryDayEntry } from "../records";

type Files = Record<string, string>;

function check(what: string, value: boolean): void {
  if (!value) throw new Error(what);
}

function same(what: string, found: string, wanted: string): void {
  if (found !== wanted) {
    throw new Error(what + ": " + found.slice(0, 600) + " instead of " + wanted.slice(0, 600));
  }
}

const folder = workspace("diary-backup-check");
const root = folder.root();
const limits = { maxBytes: 1000000000, maxEntries: 20000 };

/** One journal of its own, kept in memory; its photos lie in a real folder. */
class Diary {
  files: Files;
  journal: DiaryJournal;
  backup: DiaryBackupAccess;
  open = true;
  /** Runs once, right before the next write. */
  before: (() => void) | undefined;

  constructor(owner: string, files: Files = {}, secret?: string) {
    this.files = { ...files };
    this.journal = diaryAccount(this.storage(), { owner, node: "local:breeze" }, secret);
    this.journal.read();
    this.backup = createDiaryBackup({
      journal: this.journal,
      current: () => this.open,
      saved: () => true,
      changed: () => this.journal.reload()
    });
  }

  private write(name: string, text: string | undefined, expected?: DocumentVersion): DocumentWrite {
    const meanwhile = this.before;
    this.before = undefined;
    meanwhile?.();
    const held = this.files[name];
    const conflict =
      expected !== undefined &&
      (expected.missing === true ? held !== undefined : held !== expected.text);
    if (!conflict) {
      if (text === undefined) delete this.files[name];
      else this.files[name] = text;
    }
    return { done: () => !conflict, failed: () => false, conflict: () => conflict };
  }

  storage(): DocumentStorage {
    return {
      ready: () => true,
      failed: () => false,
      read: (name) => {
        const held = this.files[name];
        return held === undefined
          ? { ok: true, missing: true, text: "" }
          : { ok: true, missing: false, text: held };
      },
      write: (name, text) => this.write(name, text),
      remove: (name) => this.write(name, undefined),
      writeIf: (name, text, expected) => this.write(name, text, expected),
      removeIf: (name, expected) => this.write(name, undefined, expected)
    };
  }

  text(day: number): string {
    const document = this.journal.day(day).document;
    return document === "" ? "" : (diaryDayEntry(document, day)?.text ?? "?");
  }

  save(day: number, text: string, ink?: DiaryInk[]): void {
    settled(this.journal.save(day, this.journal.day(day).document, text, ink));
    same("saved", this.text(day), text);
  }

  /** The ZIP with this Diary, as the name of a file in the test's folder. */
  export(name: string, photos = true): number {
    const zip = create(root, name, limits);
    zip.writestr("manifest.json", "{}");
    const job = this.backup.write(zip, "diary/", photos);
    finished(job.step, "done");
    zip.close();
    return job.progress.missing;
  }

  import(name: string, restore = false, photos = true): DiaryImport["added"] {
    const job = this.start(name, restore, photos);
    finished(job.step, "done");
    return job.added;
  }

  start(name: string, restore = false, photos = true): DiaryImport {
    const archive = open(root, name, limits);
    const backup = this.backup.read(archive, "diary/");
    if (backup === undefined) throw new Error("unreadable " + name);
    return this.backup.add(backup, {
      restore,
      photos: photos ? { archive, folder: "diary/" } : undefined
    });
  }

  plan(name: string, restore = false): string {
    const backup = this.backup.read(open(root, name, limits), "diary/");
    const plan = backup === undefined ? undefined : this.backup.plan(backup, restore);
    return plan === undefined
      ? "none"
      : [plan.added, plan.updated, plan.deleted, plan.photos.length].join();
  }

  pictures(): number {
    let count = 0;
    for (const hash of hashes) count += this.journal.photoFiles.path(hash.hash, hash.size) ? 1 : 0;
    return count;
  }
}

/** The lines of a joined day; which entry comes first goes by the second. */
function sorted(text: string): string {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .sort()
    .join(" ");
}

function settled(write: DiaryWrite): void {
  const status = typeof write === "string" ? (write as string) : (write as () => string)();
  same("written", status, "ok");
}

function finished(step: () => string, wanted: string): void {
  let state = step();
  for (let i = 0; i < 20000 && state === "working"; i++) state = step();
  same("ended", state, wanted);
}

const hashes: { hash: string; size: number }[] = [];

function pictureBytes(seed: number, size: number, start: number[]): number[] {
  const bytes = start.slice();
  for (let i = start.length; i < size; i++) bytes.push((i * seed + (i >> 8) * 3 + seed) & 255);
  return bytes;
}

/** A made-up picture in the photo folder of DIARY. */
function picture(diary: Diary, seed: number, size: number): string {
  const bytes = pictureBytes(seed, size, [255, 216, 255, 224]);
  const hash = encodeHex(digestSha256(bytes) ?? []);
  const writer = diary.journal.photoFiles.create(hash + ".jpg", size);
  for (let i = 0; i < size; i += 65536) writer?.write(bytes.slice(i, i + 65536));
  writer?.finish();
  if (!hashes.some((item) => item.hash === hash)) hashes.push({ hash, size });
  return hash + ".jpg";
}

function addPhoto(diary: Diary, day: number, seed: number, size = 150000): string {
  const added = diary.journal.addPhotos(day, [
    {
      photo: { file: picture(diary, seed, size), width: 640, height: 480, bytes: size },
      preview: { file: picture(diary, seed + 1, 9000), width: 64, height: 48, bytes: 9000 }
    }
  ]);
  settled(added.result);
  return "![](" + added.embeds[0] + ")";
}

/** What the ZIP says, without the versions: a new journal starts its own. */
function content(name: string): string {
  const archive = open(root, name, limits);
  const document = JSON.parse(archive.readText("diary/diary.json", 100000000)) as {
    days: { versions?: string[] }[];
  };
  for (const day of document.days) delete day.versions;
  const entries = archive
    .entries()
    .map((entry) => entry.name + " " + entry.size)
    .filter((entry) => !entry.includes("diary.json"))
    .sort();
  return JSON.stringify(document) + "\n" + entries.join("\n");
}

const ink: DiaryInk[] = [{ width: 100, height: 50, paths: ["M1 1L20 20", "M5 5L9 9"] }];

function roundTrip(): void {
  const one = new Diary("one");
  one.save(20251224, "Heiligabend\n\nmit ä und 😀");
  one.save(20251225, "First\n" + addPhoto(one, 20251225, 7) + "\nafter");
  one.save(20251226, "", ink);
  one.save(20251227, "soon empty");
  one.save(20251227, "");
  one.save(20251228, "again " + addPhoto(one, 20251228, 7));
  same("nothing missing", String(one.export("one.zip")), "0");
  const names = open(root, "one.zip", limits)
    .entries()
    .map((entry) => entry.name);
  check("a page for reading", names.includes("diary/2025-12-24.md"));
  check("a drawing", names.includes("diary/drawings/2025-12-26-1.svg"));
  same("photos", String(names.filter((name) => name.includes("photos/")).length), "2");
  const page = open(root, "one.zip", limits).readText("diary/2025-12-25.md", 10000);
  check("the page shows its photo", page.includes("![](photos/" + hashes[0].hash + ".jpg)"));
  same("count", JSON.stringify(one.backup.count()), '{"days":4,"photos":1,"photoBytes":150000}');

  const two = new Diary("two");
  same("plan", two.plan("one.zip"), "4,0,0,1");
  const added = two.import("one.zip");
  same("added", JSON.stringify(added), '{"days":4,"photos":1,"skipped":0}');
  same("its photos", String(two.pictures()), "2");
  two.export("two.zip");
  same("the same again", content("two.zip"), content("one.zip"));
  const before = JSON.stringify(two.files);
  same("twice", JSON.stringify(two.import("one.zip")), '{"days":0,"photos":0,"skipped":0}');
  same("nothing written", JSON.stringify(two.files), before);
  same("itself", JSON.stringify(one.import("one.zip")), '{"days":0,"photos":0,"skipped":0}');

  // Without photos the entries come alone, and the photos later on.
  const three = new Diary("three");
  same("alone", JSON.stringify(three.import("one.zip", false, false)), '{"days":4,"photos":0,"skipped":1}');
  same("later", JSON.stringify(three.import("one.zip")), '{"days":0,"photos":1,"skipped":0}');
  // A browser keeps no photos.
  const four = new Diary("four");
  four.journal.photoFiles.root = () => undefined;
  same("no place", JSON.stringify(four.import("one.zip")), '{"days":4,"photos":0,"skipped":1}');
  one.export("texts.zip", false);
  check("no photos", !open(root, "texts.zip", limits).entries().some((entry) => entry.name.includes("photos/")));
}

function joining(): void {
  const one = new Diary("one");
  one.save(20250101, "Walk\nSwim");
  one.save(20250102, "Read");
  one.export("days.zip");
  const two = new Diary("joining");
  two.save(20250101, "Cook");
  two.save(20250102, "Read");
  same("plan", two.plan("days.zip"), "0,1,0,0");
  same("one day", String(two.import("days.zip").days), "1");
  same("both stay", sorted(two.text(20250101)), "Cook Swim Walk");
  same("again", String(two.import("days.zip").days), "0");
  two.save(20250101, "Walk\n\nCook");
  same("after an edit", two.plan("days.zip"), "0,0,0,0");
  two.save(20250101, "Walk\n\nCook\nEat");
  same("after two edits", two.plan("days.zip"), "0,0,0,0");
  two.save(20250102, "");
  same("emptied", two.plan("days.zip"), "0,0,1,0");
  same("stays empty", String(two.import("days.zip").days), "0");
  same("empty", two.text(20250102), "");
  same("comes back", String(two.import("days.zip", true).days), "1");
  same("back", two.text(20250102), "Read");

  // The journal the file came from has moved on since.
  one.save(20250101, "Walk");
  one.save(20250102, "");
  one.save(20250103, "New");
  same("newer here", one.plan("days.zip"), "0,0,1,0");
  one.import("days.zip");
  same("a removed line", one.text(20250101) + one.text(20250102) + one.text(20250103), "WalkNew");

  // An older state of the same journal takes the newer one over as it is.
  const old = { ...one.files };
  one.save(20250101, "Walk\nRun");
  one.save(20250103, "Newer");
  one.export("later.zip");
  const older = new Diary("one", old);
  same("newer there", older.plan("later.zip"), "0,2,0,0");
  older.import("later.zip");
  same("taken over", older.text(20250101) + older.text(20250103), "Walk\nRunNewer");

  // An emptied day that never knew the file's text gets it.
  const other = new Diary("other");
  other.save(20250102, "mine");
  other.save(20250102, "");
  same("not known", other.plan("days.zip"), "2,0,0,0");
}

function damage(): void {
  const one = new Diary("one");
  one.save(20250301, "Photo " + addPhoto(one, 20250301, 21));
  one.save(20250302, "Text");
  one.export("good.zip");
  const good = open(root, "good.zip", limits);
  const document = good.readText("diary/diary.json", 1000000);
  const photo = good.entries().filter((entry) => entry.name.startsWith("diary/photos/"))[0];

  function changed(name: string, text: string, photos: "all" | "none" | "wrong"): string {
    const zip = create(root, name, limits);
    zip.writestr("diary/diary.json", text);
    for (const entry of photos === "none" ? [] : good.entries()) {
      if (entry.name.includes("photos/")) {
        good.extract(entry.name, root, "piece");
        const wrong = photos === "wrong" && entry.name === photo.name;
        if (wrong) zip.writestr(entry.name, "x".repeat(entry.size));
        else zip.write(root, "piece", entry.name);
        folder.remove("piece");
      }
    }
    zip.close();
    return name;
  }

  const two = new Diary("damage");
  two.save(20250302, "here");
  const before = JSON.stringify(two.files);
  const read = (name: string) => two.backup.read(open(root, name, limits), "diary/");
  check("whole", read(changed("copy.zip", document, "all")) !== undefined);
  check("no photo", read(changed("a.zip", document, "none")) === undefined);
  const cases = [
    document.slice(0, 200),
    "[]",
    document.replace('"version":1', '"version":2'),
    document.replace('"date":"2025-03-01"', '"date":"2025-02-31"'),
    document.replace('"date":"2025-03-01"', '"date":"2025-03-02"'),
    document.replace(/"updated":"[^"]*"/, '"updated":"soon"'),
    document.replace(/"text":"Photo[^"]*"/, '"text":7'),
    document.replace('"type":"image/jpeg"', '"type":"text/html"'),
    document.replace(/"hash":"[0-9a-f]{4}/, '"hash":"../x')
  ];
  cases.forEach((text, index) => {
    check("changes " + index, text !== document);
    check("damaged " + index, read(changed("b" + index + ".zip", text, "all")) === undefined);
  });
  const wrong = two.start(changed("wrong.zip", document, "wrong"));
  finished(wrong.step, "failed");
  same("wrong photo", JSON.stringify(wrong.added), '{"days":0,"photos":0,"skipped":0}');

  // Given up, or the account changed: nothing stays.
  const stopped = two.start("good.zip");
  for (let i = 0; i < 2; i++) stopped.step();
  same("a photo came", String(two.pictures()), "2");
  stopped.stop();
  same("stopped", stopped.step(), "failed");
  same("no photo stays", String(two.pictures()), "0");
  const moved = two.start("good.zip");
  for (let i = 0; i < 2; i++) moved.step();
  two.open = false;
  finished(moved.step, "failed");
  two.open = true;
  const zip = create(root, "switched.zip", limits);
  const exporting = one.backup.write(zip, "diary/", true);
  exporting.step();
  one.open = false;
  finished(exporting.step, "failed");
  zip.abort();
  same("nothing changed", JSON.stringify(two.files), before);
  same("no photos", String(two.pictures()), "0");

  // A kill after the photos: the same import later finds and uses them.
  const killed = two.start("good.zip");
  for (let i = 0; i < 2; i++) killed.step();
  same("not saved yet", JSON.stringify(two.files), before);
  const again = new Diary("damage", two.files);
  same("later", JSON.stringify(again.import("good.zip")), '{"days":2,"photos":1,"skipped":0}');
  same("joined", sorted(again.text(20250302)), "Text here");

  // Something else is saved between looking and writing.
  const busy = new Diary("busy");
  const job = busy.start("good.zip");
  for (let i = 0; i < 2; i++) job.step();
  busy.before = () => {
    const second = new Diary("busy", busy.files);
    second.save(20250305, "meanwhile");
    busy.files = second.files;
  };
  finished(job.step, "done");
  same("both", busy.text(20250305) + busy.text(20250302), "meanwhileText");
}

/** The rows an older Breeze kept: a day whose photo has a name and lies in the records. */
function older(): void {
  const bytes = pictureBytes(5, 5000, [137, 80, 78, 71]);
  const hash = encodeHex(digestSha256(bytes) ?? []);
  hashes.push({ hash, size: bytes.length });
  const rows: RemoteWrite[] = [];
  const row = (id: string, value: string) =>
    rows.push({
      collection: "private.inbe.v1.cells",
      id,
      updated_at: 1600000000000,
      deleted_at: 0,
      document: JSON.stringify({ key: id, value })
    });
  const text = "Old ![mine](diary:20200913-1.png) end";
  for (const file of writeDiaryDay(20200913, "", text) ?? []) row(file.key, file.value);
  row(diaryFilePrefix + "20200913-1.png", JSON.stringify({ hash, count: 5, size: 5000 }));
  for (let i = 0; i < 5; i++) {
    row(diaryChunkPrefix + hash + "." + i, encodeHex(bytes.slice(i * 1024, (i + 1) * 1024)));
  }
  for (const file of writeDiaryDay(20200914, "", "Gone ![](diary:gone.png)") ?? []) {
    row(file.key, file.value);
  }
  const { backup, missing } = olderDiaryBackup(rows);
  same("older", [backup.days.length, backup.photos.length, missing].join(), "2,1,1");
  const diary = new Diary("older");
  const job = diary.backup.add(backup, { restore: false, photos: { archive: open(root, "one.zip"), folder: "" } });
  finished(job.step, "done");
  same("came in", JSON.stringify(job.added), '{"days":2,"photos":1,"skipped":0}');
  same("shows it", diary.text(20200913), "Old ![mine](photos/2020/09/13/" + hash + ".png) end");
  same("has it", String(diary.pictures()), "1");
  const plan = diary.backup.plan(backup, false);
  same("again", JSON.stringify([plan?.added, plan?.updated, plan?.photos.length]), "[0,0,0]");
  diary.export("older.zip");
  const names = open(root, "older.zip", limits).entries().map((entry) => entry.name);
  check("its own type", names.includes("diary/photos/" + hash + ".png"));

  // The journal it came from keeps the name, and its export brings the photo along.
  const source = new Diary("source");
  same("moved over", source.journal.importRows("key", rows, false) as string, "ok");
  same("knows it", JSON.stringify(source.backup.plan(backup, false)?.updated), "0");
  same("one gone", String(source.export("source.zip")), "1");
  const next = new Diary("next");
  same("through a file", JSON.stringify(next.import("source.zip")), '{"days":2,"photos":1,"skipped":0}');
  same("shown there", next.text(20200913), diary.text(20200913));
}

function many(): void {
  const one = new Diary("many");
  const size = 1200000;
  const large = pictureBytes(3, size, [255, 216, 255, 224]);
  let pending = one.files;
  for (let i = 0; i < 200; i++) {
    const day = 20240101 + Math.floor(i / 28) * 100 + (i % 28);
    large[5] = i & 255;
    large[6] = i >> 8;
    const hash = encodeHex(digestSha256(large) ?? []);
    const writer = one.journal.photoFiles.create(hash + ".jpg", size);
    for (let at = 0; at < size; at += 65536) writer?.write(large.slice(at, at + 65536));
    writer?.finish();
    const small = picture(one, 1000 + i, 30000);
    const added = one.journal.addPhotos(day, [
      {
        photo: { file: hash + ".jpg", width: 640, height: 480, bytes: size },
        preview: { file: small, width: 64, height: 48, bytes: 30000 }
      }
    ]);
    settled(added.result);
    one.save(day, "Day " + i + "\n![](" + added.embeds[0] + ")");
  }
  pending = one.files;
  check("kept", pending !== undefined);
  const timed = (what: string, work: () => void) => {
    const start = Date.now();
    work();
    print(what + " " + (Date.now() - start) + " ms");
  };
  timed("count", () => {
    one.backup.count();
  });
  timed("export 200 photos", () => {
    one.export("many.zip");
  });
  const two = new Diary("many-two");
  timed("plan", () => {
    same("plan", two.plan("many.zip"), "200,0,0,200");
  });
  let longest = 0;
  timed("import 200 photos", () => {
    const job = two.start("many.zip");
    let state = "working";
    while (state === "working") {
      const start = Date.now();
      state = job.step();
      longest = Math.max(longest, Date.now() - start);
    }
    same("came in", JSON.stringify(job.added), '{"days":200,"photos":200,"skipped":0}');
  });
  print("longest step " + longest + " ms");
  two.export("many-two.zip");
  same("many again", content("many-two.zip"), content("many.zip"));
}

export function main(): void {
  check("helpers", encodeUtf8("a").length === 1 && decodeHex("00")?.length === 1);
  for (const [name, work] of [
    ["a journal comes back whole from its file", roundTrip],
    ["days are joined, and what was removed stays away", joining],
    ["a damaged or interrupted import changes nothing", damage],
    ["the records of an older Breeze", older]
  ] as [string, () => void][]) {
    work();
    print("PASS " + name);
  }
  many();
  print("PASS 200 photos");
  folder.close();
}
