import { print } from "ziran";
import { startDiary } from "../standalone";
import { diaryEntryText, diaryDay, diaryDays, sameDiaryEntry } from "../records";
import { diaryInk, diaryInkSvg, validDiaryInk } from "../handwriting";
import { writeDiaryDay } from "../changes";
import { scanReviewChecks } from "./scan-review-checks";

const ink = [{ width: 120, height: 60, paths: ["M1 2L3 4Q5 6 7 8"] }];
function inkChecks() {
  expect(validDiaryInk(ink), "accept bounded vector strokes");
  expect(
    !validDiaryInk([{ width: 120, height: 60, paths: ['M1 2\"/><script/>'] }]),
    "reject SVG markup injection"
  );
  expect(
    !validDiaryInk([{ width: 120, height: 60, paths: ["M1 2L999999 3"] }]),
    "reject unbounded coordinates"
  );
  expect(
    !validDiaryInk([{ width: 120, height: 60, paths: ["M1 2Q3 4"] }]),
    "reject incomplete geometry"
  );
  expect(
    diaryInkSvg(ink[0]).includes('stroke="currentColor"'),
    "SVG uses live theme color"
  );
  const files: Record<string, string> = {};
  const writes = writeDiaryDay(20260102, "", "", ink);
  expect(writes !== undefined, "write vector-only entry");
  for (const write of writes ?? []) files[write.key] = write.value;
  const document = diaryDay(files, 20260102) ?? "";
  expect(
    JSON.stringify(diaryInk(document)) === JSON.stringify(ink),
    "vector bytes round trip"
  );
  expect(diaryDays(files, () => false).includes(20260102), "vector-only day qualifies");
  const edited = writeDiaryDay(20260102, document, "Corrected transcription");
  for (const write of edited ?? []) files[write.key] = write.value;
  const updated = diaryDay(files, 20260102) ?? "";
  expect(
    JSON.stringify(diaryInk(updated)) === JSON.stringify(ink),
    "text edit preserves handwriting"
  );
  const cleared = writeDiaryDay(20260102, updated, "Corrected transcription", []);
  for (const write of cleared ?? []) files[write.key] = write.value;
  const withoutInk = diaryDay(files, 20260102) ?? "";
  expect(
    !sameDiaryEntry(updated, withoutInk, 20260102),
    "vector changes refresh the editor"
  );
}

// Run on a private display with an isolated ZX_NAMESPACE_ROOT.
let user = "scan-test-a";
const runtime = startDiary(
  () => {},
  () => ({ owner: "", node: "", localUser: user })
);
let phase = 0,
  originalScope = 0;
let pending: (() => string) | undefined;
let detachedFrames = 0;
let originalScopeId: string | undefined;
function expect(value: boolean, label: string) {
  if (!value) throw new Error("FAIL scan storage: " + label);
  print("PASS scan storage: " + label);
}
function frame(): boolean {
  runtime.frame();
  if (runtime.status.value !== "ok") return true;
  const scope = runtime.scopeRevision.value;
  if (phase === 0) {
    inkChecks();
    scanReviewChecks(expect);
    originalScope = scope;
    originalScopeId = runtime.scopeId();
    expect(runtime.scanRead(20260230, scope) === undefined, "reject invalid date");
    expect(runtime.scanRead(20260101, scope) === "", "new entry is empty");
    const result = runtime.scanSave(20260101, scope, "", "Reviewed scan", ink);
    if (typeof result === "string") expect(result === "ok", "save reviewed scan");
    else pending = result;
    phase = 1;
  } else if (phase === 1) {
    if (pending !== undefined) {
      const status = pending();
      if (status === "pending") return true;
      expect(status === "ok", "save reviewed scan");
      pending = undefined;
    }
    const document = runtime.scanRead(20260101, scope);
    expect(
      document !== undefined && diaryEntryText(document, 20260101) === "Reviewed scan",
      "read saved text"
    );
    const result = runtime.scanSave(20260101, scope, "", "Overwrite from stale review");
    if (typeof result === "string")
      expect(result === "conflict", "reject stale review");
    else pending = result;
    phase = 2;
  } else if (phase === 2) {
    if (pending !== undefined) {
      const status = pending();
      if (status === "pending") return true;
      expect(status === "conflict", "reject stale review");
      pending = undefined;
    }
    user = "scan-test-b";
    phase = 3;
  } else if (phase === 3) {
    expect(scope !== originalScope, "scope revision changes");
    expect(
      runtime.scopeId() !== originalScopeId,
      "paper settings identity changes with account"
    );
    expect(
      runtime.scanRead(20260101, originalScope) === undefined,
      "reject prior scope read"
    );
    expect(
      runtime.scanSave(20260101, originalScope, "", "Wrong account") === "unavailable",
      "reject prior scope write"
    );
    expect(runtime.scanRead(20260101, scope) === "", "second journal stays empty");
    user = "scan-test-a";
    phase = 4;
  } else if (phase === 4) {
    expect(
      runtime.scopeId() === originalScopeId,
      "paper settings identity returns to original account"
    );
    const document = runtime.scanRead(20260101, scope);
    expect(
      document !== undefined && diaryEntryText(document, 20260101) === "Reviewed scan",
      "first journal preserved"
    );
    expect(
      JSON.stringify(diaryInk(document ?? "")) === JSON.stringify(ink),
      "stored handwriting survives scope switches"
    );
    const result = runtime.scanSave(
      20260102,
      scope,
      "",
      "Saved after review closed",
      ink
    );
    if (typeof result === "string") expect(result === "ok", "start detached save");
    else pending = result;
    // Closing review drops its polling callback; a scope change must not
    // abandon the storage transaction or put its data in the next journal.
    user = "scan-test-b";
    phase = 5;
  } else if (phase === 5) {
    if (++detachedFrames < 10) return true;
    if (pending !== undefined) {
      const status = pending();
      if (status === "pending") return true;
      expect(status === "ok", "finish detached save across scope change");
      pending = undefined;
    }
    expect(
      runtime.scanRead(20260102, scope) === "",
      "detached save stays out of second journal"
    );
    user = "scan-test-a";
    phase = 6;
  } else if (phase === 6) {
    const document = runtime.scanRead(20260102, scope);
    expect(
      document !== undefined &&
        diaryEntryText(document, 20260102) === "Saved after review closed",
      "detached save persists in original journal"
    );
    print("SCAN_STORAGE_COMPLETE");
    phase = 7;
  }
  return true;
}
export default (
  <window title="Diary scan storage check" w={300} h={200}>
    <main onFrame={frame}>Scan storage regression</main>
  </window>
);
