import {
  bindScan,
  closeScan,
  reviews,
  savedEntries,
  scanSaving,
  discardAsked,
  chooseReviewMode,
  saveReview,
  nextScanPage,
  requestScanClose,
  scanDate
} from "../scan";

/** Exercise review decisions without opening or substituting a camera. */
export function scanReviewChecks(expect: (ok: boolean, label: string) => void) {
  expect(scanDate("2028-02-29") === 20280229, "accept leap-day scan date");
  expect(scanDate("2027-02-29") === 0, "reject impossible scan date");
  expect(scanDate("2027-1-01") === 0, "require readable ISO date");
  const ink = [{ width: 12, height: 8, paths: ["M1 2L3 4"] }];
  let calls = 0;
  bindScan(
    77,
    () => "",
    (_day, base, text, strokes) => {
      calls++;
      expect(base === "reviewed bytes", "save exact reviewed base");
      expect(text === "Existing\n\nScanned", "append reviewed transcription");
      expect(strokes?.length === 2, "append original pen strokes");
      return "ok";
    }
  );
  reviews.value = [
    {
      date: "2027-01-01",
      day: 20270101,
      text: "Scanned",
      ink,
      base: "reviewed bytes",
      existingText: "Existing",
      existingInk: ink,
      mode: "",
      saved: false,
      error: ""
    }
  ];
  saveReview(0);
  expect(
    calls === 0 && reviews.value[0].error === "diary_scan_choose_mode",
    "require explicit existing-entry choice"
  );
  chooseReviewMode(0, "append");
  saveReview(0);
  saveReview(0);
  expect(
    calls === 1 && reviews.value[0].saved && savedEntries.value === 1,
    "save reviewed entry once"
  );
  nextScanPage();
  expect(
    reviews.value.length === 0 && !discardAsked.value,
    "continue after saved page"
  );
  bindScan(
    77,
    () => "",
    () => "conflict"
  );
  reviews.value = [
    {
      date: "2027-01-02",
      day: 20270102,
      text: "Scanned",
      ink,
      base: "old bytes",
      existingText: "",
      existingInk: [],
      mode: "",
      saved: false,
      error: ""
    }
  ];
  saveReview(0);
  expect(
    !reviews.value[0].saved && reviews.value[0].error === "diary_scan_conflict",
    "retain review after conflicting save"
  );
  expect(!requestScanClose() && discardAsked.value, "protect unsaved review on close");
  discardAsked.value = false;
  nextScanPage();
  expect(
    reviews.value.length === 1 && discardAsked.value,
    "protect unsaved review on next page"
  );
  nextScanPage(true);
  expect(
    reviews.value.length === 0 && savedEntries.value === 1,
    "discard only unsaved page review"
  );
  bindScan(
    78,
    () => "",
    () => "ok"
  );
  expect(
    reviews.value.length === 0 && !scanSaving.value,
    "clear review on scope change"
  );
  closeScan();
}
