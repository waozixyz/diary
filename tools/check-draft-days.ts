// Leaving a day, a failed save and a kill at every storage step keep the text
// of the day exactly once: ziran run tools/check-draft-days.ts
import { print } from "ziran";
import type { DocumentStorage, DocumentVersion, DocumentWrite } from "ziran/storage/documents";
import { diaryAccount, diaryId, diarySource } from "../account";
import { storedDiaryText } from "../drafts";
import { diaryLinkProvider } from "../links";
import {
  closeDiaryDay,
  diaryDaySaved,
  diaryPhotoFrame,
  edit,
  keepDiaryDraft,
  saveDiaryDay
} from "../view";

const today = 20261223;
const yesterday = 20261222;
type Files = Record<string, string>;

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

/** Documents that are written one at a time, `step` by step, in their order. */
class Device {
  files: Files;
  /** What the disk held after each write, as a kill at that moment leaves it. */
  disks: Files[] = [];
  failVersions = false;
  slow: boolean;
  private queue: (() => void)[] = [];

  constructor(files: Files, slow: boolean) {
    this.files = { ...files };
    this.slow = slow;
  }

  step(): void {
    const next = this.queue.shift();
    if (next !== undefined) next();
  }

  settle(): void {
    while (this.queue.length > 0) this.step();
  }

  private change(
    name: string,
    text: string | undefined,
    expected: DocumentVersion | undefined
  ): DocumentWrite {
    let state = "pending";
    this.queue.push(() => {
      const held = this.files[name];
      if (expected !== undefined && this.failVersions) state = "failed";
      else if (
        expected !== undefined &&
        (expected.missing === true ? held !== undefined : held !== expected.text)
      )
        state = "conflict";
      else {
        if (text === undefined) delete this.files[name];
        else this.files[name] = text;
        this.disks.push({ ...this.files });
        state = "done";
      }
    });
    if (!this.slow) this.settle();
    return {
      done: () => state === "done",
      failed: () => state === "failed",
      conflict: () => state === "conflict"
    };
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
      write: (name, text) => this.change(name, text, undefined),
      remove: (name) => this.change(name, undefined, undefined),
      writeIf: (name, text, expected) => this.change(name, text, expected),
      removeIf: (name, expected) => this.change(name, undefined, expected)
    };
  }
}

/** Diary as one process runs it: a journal, its open day and its frames. */
class Diary {
  device: Device;
  journal: ReturnType<typeof diaryAccount>;
  provider: ReturnType<typeof diaryLinkProvider>;

  constructor(device: Device) {
    this.device = device;
    this.journal = diaryAccount(device.storage(), { owner: "alice", node: "local:breeze" });
    this.provider = diaryLinkProvider(this.journal, () => true, () => {}, () => {});
  }

  frame(): void {
    diaryPhotoFrame();
    this.device.step();
  }

  async wait(milliseconds: number): Promise<void> {
    const end = Date.now() + milliseconds;
    while (Date.now() < end) {
      this.frame();
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  }

  open(day: number): boolean {
    return (
      this.provider.open?.({
        source: diarySource, id: diaryId, local_date: day, start_minute: 0
      }) === "ok"
    );
  }

  /** What the day buttons do: save, and open the other day once that is done. */
  go(day: number): boolean {
    saveDiaryDay();
    for (let i = 0; i < 40; i++) {
      if (diaryDaySaved()) return this.open(day);
      this.frame();
    }
    return false;
  }

  finish(): void {
    for (let i = 0; i < 40; i++) this.frame();
  }

  text(day: number): string {
    return storedDiaryText(this.journal.day(day).document, day) ?? "unreadable";
  }

  close(): void {
    closeDiaryDay();
    this.journal.release();
  }
}

/** Start on `disk` as after a kill, on either day, and read what was typed. */
function restart(disk: Files, first: number, label: string): string {
  const diary = new Diary(new Device(disk, false));
  expect(diary.open(first), label + ": opens after a kill");
  diary.finish();
  expect(diary.go(first === today ? yesterday : today), label + ": other day after a kill");
  diary.finish();
  expect(diary.go(first), label + ": back after a kill");
  diary.finish();
  const text = diary.text(today);
  expect(diary.journal.draft() === undefined, label + ": no draft stays behind");
  diary.close();
  return text;
}

/** A kill after any write leaves one of the typed texts, never an older one than before. */
function checkKills(device: Device, typed: string[], label: string): void {
  let newest = 0;
  for (let i = 0; i < device.disks.length; i++) {
    for (const first of [today, yesterday]) {
      const text = restart(device.disks[i], first, label);
      const at = typed.indexOf(text, newest);
      expect(at >= 0, label + ": after write " + i + " the day reads " + JSON.stringify(text));
      if (first === yesterday) newest = at;
    }
  }
}

async function type(diary: Diary, texts: string[]): Promise<void> {
  edit(texts[0]);
  // Changed once more after a second, so the draft comes before the version.
  await diary.wait(1000);
  edit(texts[1]);
  await diary.wait(1100);
  expect(diary.journal.draft()?.text === texts[1], "a draft is written while typing goes on");
  expect(diary.text(today) !== texts[1], "the version still waits");
}

async function leaving(slow: boolean, last: string, label: string): Promise<void> {
  const device = new Device({}, slow);
  const diary = new Diary(device);
  const texts = ["Good", "Good day\nTwo", last];
  expect(diary.open(today), "opens");
  await type(diary, texts);
  edit(last);
  expect(diary.go(yesterday), label + ": leaves the day");
  expect(diary.go(today), label + ": comes back");
  diary.finish();
  expect(
    diary.text(today) === last,
    label + ": the day reads " + JSON.stringify(diary.text(today))
  );
  expect(diary.journal.draft() === undefined, label + ": the draft is gone");
  diary.close();
  device.settle();
  checkKills(device, ["", ...texts], label);
  print("PASS " + label);
}

async function closing(slow: boolean): Promise<void> {
  const label = "closing the journal" + (slow ? ", slow storage" : "");
  const device = new Device({}, slow);
  const diary = new Diary(device);
  const texts = ["Good", "Good day", "Good day, and more"];
  expect(diary.open(today), "opens");
  await type(diary, texts);
  edit(texts[2]);
  saveDiaryDay();
  diary.close();
  device.settle();
  checkKills(device, ["", ...texts], label);
  print("PASS " + label);
}

async function failedSave(slow: boolean): Promise<void> {
  const label = "a failed save" + (slow ? ", slow storage" : "");
  const device = new Device({}, slow);
  const diary = new Diary(device);
  const texts = ["Good", "Good day", "Good night", "Good night all"];
  expect(diary.open(today), "opens");
  await type(diary, texts);
  device.failVersions = true;
  edit(texts[2]);
  expect(!diary.go(yesterday), label + ": the day stays open");
  expect(diary.journal.draft()?.text === texts[2], label + ": the draft holds the newest text");
  device.failVersions = false;
  edit(texts[3]);
  expect(diary.go(yesterday) && diary.go(today), label + ": saves on the next try");
  diary.finish();
  expect(diary.text(today) === texts[3], label + ": the text is there once");
  diary.close();
  device.settle();
  checkKills(device, ["", ...texts], label);
  print("PASS " + label);
}

/** Home right after typing: what is handed over then is all the next start has. */
async function background(slow: boolean): Promise<void> {
  const label = "the background" + (slow ? ", slow storage" : "");
  const device = new Device({}, slow);
  const diary = new Diary(device);
  expect(diary.open(today), "opens");
  // At once, during a running write, twice, and while a removal runs.
  const disks: Files[] = [];
  const steps = ["G", "Good day", "Good day.", "Good day. Two"];
  for (let i = 0; i < steps.length; i++) {
    if (i === 1) {
      edit("Good");
      await diary.wait(2010);
    }
    if (i === 3) {
      saveDiaryDay();
      while (!diaryDaySaved()) diary.frame();
    }
    edit(steps[i]);
    keepDiaryDraft();
    keepDiaryDraft();
    device.settle();
    disks.push({ ...device.files });
  }
  diary.finish();
  expect(diary.go(yesterday) && diary.go(today), label + ": saves");
  diary.finish();
  expect(diary.text(today) === steps[3], label + ": the text is there once");
  expect(diary.journal.draft() === undefined, label + ": the draft is gone");
  diary.close();
  for (let i = 0; i < steps.length; i++) {
    const text = restart(disks[i], today, label);
    expect(text === steps[i], label + ": step " + i + " reads " + JSON.stringify(text));
  }
  print("PASS " + label);
}

/** The other device's text and this device's draft are both kept, once. */
async function elsewhere(): Promise<void> {
  const label = "a version from elsewhere";
  const device = new Device({}, false);
  const diary = new Diary(device);
  expect(diary.open(today), "opens");
  await type(diary, ["Good", "Good day"]);
  diary.close();
  const other = new Diary(device);
  expect(other.journal.save(today, "", "Tablet") === "ok", label + ": arrives");
  device.disks = [];
  expect(other.open(today), label + ": opens");
  other.finish();
  const both = "Tablet\n\nGood day";
  expect(other.text(today) === both, label + ": both texts once");
  other.close();
  checkKills(device, [both], label);
  print("PASS " + label);
}

export async function main() {
  for (const slow of [false, true]) {
    const how = slow ? ", slow storage" : "";
    await leaving(slow, "Good day\nTwo and more", "typing on" + how);
    await leaving(slow, "Good day\nTw", "taking a letter back" + how);
    await leaving(slow, "Bad day\nThree\n", "changing it" + how);
    await leaving(slow, "", "emptying it" + how);
    await closing(slow);
    await failedSave(slow);
    await background(slow);
  }
  await elsewhere();
  print("draft day checks passed");
}
