// Photos that can't be read yet: python3 tools/check-photo-arrival.py
import { print } from "ziran";
import { DiaryEditor, DiaryNotices } from "../editor";
import type { DiaryPhoto } from "../photo";
import { diaryPhotoFrame, openDiaryDay, refreshDiaryGallery } from "../view";
import "ziran/mui/palette.css";
import "ziran/mui/foundation.css";
import "ziran/mui/surfaces.css";
import "ziran/mui/snackbar.css";
import "ziran/mui/controls.css";
import "../standalone.css";
import "../view.css";

const place = "photos/2026/12/23/" + "a".repeat(64) + ".jpg";
const entry = JSON.stringify({
  version: 1,
  date: "2026-12-23",
  text: "Before\n![](" + place + ")",
  photos: []
});

let tries = 0;
let readable = false;
let step = 0;
let next = 0;

function expect(condition: boolean, message: string): void {
  if (!condition) {
    throw message;
  }
}

// What an account does while another device uploads the photo, or takes it out of the trash.
function photo(): DiaryPhoto | undefined {
  tries++;
  return readable
    ? {
        frame: () => false,
        status: () => "ready",
        source: () => undefined,
        close: () => {}
      }
    : undefined;
}

// The program outside looks at the window whenever a step is printed.
function advance(time: number) {
  if (next === 0) {
    next = time + 1000;
  }
  if (time < next) {
    return;
  }
  next = time + 1500;
  step++;
  if (step === 1) {
    expect(tries === 1, "one attempt without a sync");
    print("missing");
  } else if (step === 2) {
    refreshDiaryGallery();
  } else if (step === 3) {
    expect(tries === 2, "a sync tries again");
    print("still missing");
    next = time + 15000;
  } else if (step === 4) {
    refreshDiaryGallery();
  } else if (step === 5) {
    expect(tries === 3, "every sync tries again");
    print("told");
  } else if (step === 6) {
    readable = true;
    refreshDiaryGallery();
  } else if (step === 7) {
    expect(tries === 4, "the photo is read");
    refreshDiaryGallery();
  } else if (step === 8) {
    expect(tries === 4, "a photo that is shown stays");
    print("passed");
  }
}

expect(
  openDiaryDay(
    20261223,
    entry,
    () => "ok",
    photo,
    () => []
  ),
  "open the day"
);

export default (
  <window title="Diary photos" w={400} h={700}>
    <main
      className="mui mui-light diary diary-standalone"
      onFrame={(time) => {
        advance(time);
        return diaryPhotoFrame();
      }}
    >
      <div className="diary-journal">
        <DiaryEditor locale={() => 0} />
      </div>
      <DiaryNotices locale={() => 0} />
    </main>
  </window>
);
