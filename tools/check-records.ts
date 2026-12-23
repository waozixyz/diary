import { print } from "ziran";
import { diaryEntryText, diaryDay, diaryDays, sameDiaryEntry } from "../records";
import { diaryInk, diaryInkSvg, validDiaryInk } from "../handwriting";
import { writeDiaryDay } from "../changes";
import { sha256 } from "ziran/crypto/sha256";
import { encodeHex } from "ziran/bytes/hex";
import { encodeUtf8 } from "ziran/text/utf8";
import { spacedTime } from "../clock";
import { diaryDayEntry, diaryPhotoReferences } from "../records";

function timeChecks() {
  const time = "14:07";
  const place = (left: string, right: string) => spacedTime(left + right, left + "**14:07**" + right, time);
  expect(place("", "") === undefined, "time alone");
  expect(place("Good day. ", "") === undefined, "time after a space");
  expect(place("First\n", "\nLast") === undefined, "time on an empty line");
  expect(place("Good day.", "") === " **14:07**", "time after text");
  expect(place("First\n", "Good day.") === "**14:07** ", "time before text");
  expect(place("Good", "day") === " **14:07** ", "time inside text");
  expect(place("At 14:07", " again 14:07") === " **14:07**", "time beside the same time");
  expect(spacedTime("At **14:07**", "At **14:0714:07**", time) === " **14:07**", "time joined to a bold time");
  expect(spacedTime("Good day", "**14:07** day", time) === undefined, "time over selected text");
}

// Original v1 documents and media metadata, without involving an account or camera.
function legacyChecks() {
  const original = '{"version":1,"date":"2026-01-03","text":"","photos":[{"file":"photo.png","name":"Original image"}],"extra":{"keep":true}}';
  const files: Record<string, string> = {};
  const bytes = encodeUtf8(original);
  const hash = sha256(original);
  files["cell.diary.chunk." + hash + ".0"] = encodeHex(bytes);
  files["cell.diary.file.2026-01-03.json"] = JSON.stringify({ hash, count: 1, size: bytes.length });
  files["cell.diary.file.photo.png"] = JSON.stringify({ hash: "a".repeat(64), size: 100 });
  expect(diaryDay(files, 20260103) === original, "read original document bytes");
  expect(diaryDays(files, () => false).includes(20260103), "older photo-only day qualifies");
  const entry = diaryDayEntry(original, 20260103);
  expect(entry !== undefined && entry.text === "" && entry.photos.length === 1, "read older attachment list");
  const references = diaryPhotoReferences("", entry?.photos ?? []);
  expect(references.length === 1 && references[0].destination === "diary:photo.png", "retain older attachment for rendering");
  const text = "Edited journal\n![Original image](diary:photo.png)";
  for (const write of writeDiaryDay(20260103, original, text) ?? []) files[write.key] = write.value;
  const edited = diaryDay(files, 20260103) ?? "";
  expect(diaryEntryText(edited, 20260103) === text, "edit older record through original chunks");
  expect(edited.includes('"extra":{"keep":true}'), "preserve unrelated original fields");
  expect(diaryDayEntry(edited, 20260103)?.photos.length === 1, "mirror inline image for older readers");
  expect(diaryDays(files, () => false).includes(20260103), "edited photo day remains readable");
  for (const write of writeDiaryDay(20260103, edited, "Edited journal") ?? []) files[write.key] = write.value;
  expect(diaryDayEntry(diaryDay(files, 20260103) ?? "", 20260103)?.photos.length === 0, "removed inline image stays removed");
  files["cell.diary.chunk." + hash + ".0"] = "00";
  files["cell.diary.file.2026-01-03.json"] = JSON.stringify({ hash, count: 1, size: bytes.length });
  expect(diaryDay(files, 20260103) === undefined, "reject damaged original chunk");
}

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

function expect(value: boolean, label: string) {
  if (!value) throw new Error("FAIL record compatibility: " + label);
  print("PASS record compatibility: " + label);
}
inkChecks();
legacyChecks();
timeChecks();
