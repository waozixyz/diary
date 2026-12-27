# Diary: usage and development

[Back to Diary](../README.md)

## Using Diary

Diary opens today’s editor without requiring sign-in. While signed out it saves
entries in a device-local journal, separate from each account. Signing out
returns to that journal. Tap the profile picture at the top right to manage your
account. Diary opens and edits the original Breeze version 1 day records.
Signed-in Diary uses its Entity account and preferred node for sync.
On Android, restore the matching Entity account in Diary before opening an
entry from Habits. The selected owner and node must match in both apps.

Diary uses the neutral `ziran/app/links` protocol and has no dependency on the
Habits package. `DiaryService` exports API 1 with the existing
`xyz.waozi.habits.links` contract at version 1; that stable wire name is retained
for installed clients. Its read operation returns days containing authored text or a valid
photo. Open brings up the same day editor used in the Diary window. Guests
and mismatched account scopes receive `unavailable`. While signed out, a
caller can read and open the journal of the historical Breeze user it supplies.
Each device-local journal has its own storage and never syncs.

Diary opens the selected account’s local journal immediately, even before its
first download. Edits persist in the account’s outbox across restarts. Diary
retries sync in the background while open and downloads the node’s records
before uploading local edits. Changing the account or preferred node closes
the editor and loads that scope’s journal.
The journal opens the current local date in a full-height editor at startup in
standalone Diary and Breeze. Previous/next day buttons, Today and the monthly
calendar navigate entries. On wide screens the calendar opens beside the editor.
The calendar starts on Monday and marks written
days; future dates are disabled. Startup preserves an already open entry or
draft, including entries opened through a link.

Tap a line to edit its original Markdown, including the markers for headings,
lists and styled text. The rest of the entry stays formatted. Moving to another
line or leaving the editor restores the formatting. The clock inserts a bold
timestamp at the caret. Undo and redo are beside the date controls.

Diary asks for permission when someone first taps the spelling check. Declining
keeps the entry on the device. Acceptance is stored per account on this device.
Opening Profile never requests or changes this permission. `tools/check-spelling.ts`
tests the consent flow without a network.

The journal reads local entries while account sync runs in the background.
The date header contains day navigation. The editor respects existing device
preferences for tool order and visibility.

Text saves after two seconds of idle time and before day navigation. Typing
continues during pending writes. Navigation waits for those edits to save.
While typing goes on, a draft of the open day is kept on the device at most
two seconds after the first change it does not hold yet, and at once when the
app goes to the background or its desktop window is closed. The draft is one
account-scoped document beside the outbox, replaced atomically, never queued
for upload, and removed once a version holds the same text. When a day opens
after the app was closed with a newer draft, the draft becomes a normal
version; if another device changed the day since the draft began, both texts
are kept, the synced one first.
A failed save keeps the current entry and offers Retry.

A version of a day names the versions it was written from: `origins` in its manifest
holds the start of their hashes, the newest first. When a sync brings a version that
does not know the one here, both were written at the same time and `merge.ts` joins
them line by line against the newest version they have in common. A line that one
device removed is gone, a line that both changed stays in both forms. The older app
versions write no `origins`; theirs only replaces a day without changes of its own.
If such a version holds nothing that the last one here added, but text of its own,
the older app had not seen the last one and both are joined. An older app that
returns to the state before takes something out, and that stays out.
`tools/check-merge.ts` tests the joining, `python3 tools/check-day-merge.py` the
whole way between devices and a private node. It needs `build/photo-sync-device`.

The photo button opens the system's picker for up to ten pictures; on a day with
photos it is inside the gallery. Each picture is kept as an upright JPEG of at
most 2560 pixels with a 512 pixel copy, without location or other metadata. The
chosen file stays as it is. Both copies are named after their SHA-256 in a
private folder of this journal, and the photo is an Entity photo record. Such a
record waits on this device until its picture and preview are uploaded: each is
sealed into a file, sent to the account's `entity` storage, and only then the record
goes out with the ordinary sync. The same picture always becomes the same blob, so
an interrupted upload starts again and nothing is stored twice. Without an account
nothing is sent. `python3 tools/check-photo-sync.py` tests this with a private node
and needs `build/photo-sync-device`, built from `tools/check-photo-sync.ts`.

A photo that can't be read yet leaves its place empty and is tried again after every
sync. A message says that it is missing only when that still fails after 15 seconds.
`python3 tools/check-photo-arrival.py` tests this on a private display.

A photo opens large when it is pressed, and can be removed there; for eight seconds a
message offers to undo that. Removing takes the embed out of the entry at once. The
photo itself goes to the account's trash only if Diary added it (`from: "diary"` in its
record) and no entry or draft on this device names it. Its blobs move first, then the
record with `trashed` and `trashed_from`. A device that still shows a trashed photo
takes it back, so two offline devices never lose one. The node deletes trashed blobs
after 30 days; local files go on a removal after that.

Photos appear inline. The gallery is available on days with photos or
attachments. Choosing a photo inserts its Markdown at the retained caret and
saves through the account outbox. Photos outside the viewport release their
display handles. The editor shows older attachment lists as embeds in memory
and leaves the stored document unchanged when opening them.

## Embedded Diary

Import `createEmbeddedDiary` and `EmbeddedDiary` from `waozi/diary/embedded`.
Create one session with a callback that returns the current Entity scope, the
historical local scope when signed out, or `undefined`, and a second callback
that shows the Diary tab when a day opens. Register `session.links` with the
host's Habits link store to share the same journal. Render
`<EmbeddedDiary session={session} locale={locale} />` in the host's theme.
Call `session.frame()` from the host's frame callback even while the tab is
hidden. An optional third argument returns whether Diary may use the network.
While it returns `false`, records, photos and backups stay on this device and
running transfers end at once; everything local works on, and what waits is
sent after it returns `true` again. Spelling correction needs the network too.
`../../ziran/ziran/tools/private-app python3 -B tools/check-sync-pause.py` tests this
and needs `build/sync-pause-device`, built from `tools/check-sync-pause.tsx`
with `--target native`. Call `session.keepDraft()` in the window's
`onCloseRequest` and before every other `close()`; a desktop program ends without
another frame, and words typed in the last two seconds would be lost. The account
scope must match the Entity selection in the host's
storage. Local scope uses the historical Breeze `localUser`.

Call `session.service(JSON.stringify({endpoint, scope, request}))` to submit
and poll the import in-process. Use the same envelope and receive the same
status replies as the installed import. The scoped journal, editor and
migration service share the host's Diary store.

## Installed day list

Import `App` and `createDiaryTab` from `waozi/diary/embedded`. Create one
session with a callback that returns the host's current Entity `{owner, node}`,
the signed-out `{owner: "", node: "", localUser}` for a historical Breeze user,
or `undefined` when neither is available. Render `<App session={session} locale={locale} />`
inside the host's theme, where `locale` returns the current language index.
The tab reads dates from the installed Diary app and opens its editor for the
selected date. Changing the host scope clears the tab's previous dates.

## Installed Breeze import

Call `diary.v1.import` through the installed links contract with the same
outer `scope` as the embedded session and a JSON string containing
`{id, rows, syncEnabled?}`. Each batch contains 1–16 `RemoteWrite` rows with
original Diary cell or legacy media IDs, millisecond update timestamps,
second-based tombstones and original document strings. Entity scopes must
match Diary's selected owner and node. Account imports queue for sync by
default. Set `syncEnabled: false` to keep a batch on the device. Device-local
imports always stay on the device.

Poll `diary.v1.import-result` with that same scope and a JSON string containing
`{id}`. Wait on `pending`. On `retry`, submit the same batch again. An
`unavailable` result can indicate a scope that is no longer selected or an ID
that was never accepted. `ok` confirms the scoped records and receipt are on
disk. Newer destination rows win. Equal-timestamp differences return
`conflict` for the whole batch. Use a fresh ID for changed data.

Breeze can submit original photo bytes as `cell.diary.chunk.HASH.N` rows and
original `private.entity.v1.photos` metadata with `syncEnabled: false`.
Diary verifies the content hash when opening those photos and respects
Entity tombstones and trash state.

## Backup

`waozi/diary/backup` writes the whole journal under a folder of a ZIP and adds one to a
journal; Breeze makes the ZIP and shows the dialogs. `DiaryRuntime.backup()` gives the
open journal to `createDiaryBackup`. Its jobs work in steps, one per frame.

- `diary.json` holds every day with its time, Markdown, drawings and `versions`, and
  every photo with what its record says. `photos/` and `photos/small/` hold the
  pictures, named after their SHA-256. `<date>.md` and `drawings/` are only for reading.
- Photos come from this device, from kept encrypted parts or from the account. Those that
  can't be had are counted, and without a connection the rest isn't tried one by one.
- An import joins a day like two devices do. `versions` only help to see which text is
  newer. No journal takes them over; it notes the hash that the text has as a new day.
- Days emptied since stay empty unless the import is asked to bring them back.
- Photos are written first, each safely on the disk. All days and photo records follow in
  one write, so an interrupted import changes nothing and can be repeated.
- `olderDiaryBackup` makes the same from the records of an older Breeze.

Check it with `tools/check-backup.ts`, and between devices with
`tools/check-backup-sync.py`. That one uses a private node and up to three devices:
photos and small copies that only the account has, the count of what is missing
without a connection or on the node, drawings of two devices, repeated and
interrupted imports. It compares every picture with its hash and requires that a
repeated import or sync sends nothing. It needs `build/backup-sync-device` and
`build/photo-sync-device`.

## Development

Use the current C Ziran checkout. From its root, restore the exact package
closure in Diary's lock and check and build the app:

```sh
(cd ../../waozi/diary && ../../ziran/ziran/ziran install)
node_modules/.bin/tsc -p ../../waozi/diary/tsconfig.json
./ziran check ../../waozi/diary/app.tsx
sh ../../waozi/diary/android/build.sh build
./ziran package ../../waozi/diary/build/diary.zx --sdk-from ../../waozi/diary/app.tsx -o ../../waozi/diary/build/linux
```

Launch `../../waozi/diary/build/linux/ziran-ui --config ../../waozi/diary/build/linux/launch.json`.
Android's wrapper builds
`diary.zx` and packages that portable image. To verify the identical image on
both targets, build it once, package it with the Linux command above, then
pass `../../waozi/diary/build/diary.zx` to the SDK's `android/build.sh` with Diary's
manifest. Retain the image digest with each target's measurements.
The Android command produces
`../../waozi/diary/build/diary.apk` and `diary.symbols.zip` in the same flat
directory. It uses debug signing by default. Set `ZIRAN_ANDROID_ABIS=x86_64`
for an x86_64 emulator build or list additional ABIs in that variable.

Diary retains package `xyz.waozi.diary` and the canonical installed-service
provider `org.ziranlang.installedapp.diary`. A differently named development
package cannot coexist with the installed Diary while exporting that same
service identity. Do not rename or remove the provider or uninstall the real
app to work around this conflict. Device verification must coordinate a fresh
in-place development update that preserves the installed app's data and signer.
When testing staged packages, point `ZIRAN_REGISTRY` at the coordinated registry
that serves the artifacts in the lock.
Use `../../ziran/ziran/ziran update` from the Diary directory when intentionally
refreshing its lock.

Record and original ink compatibility checks run without a display or account:
`../../ziran/ziran/tools/private-app ../../ziran/ziran/ziran run tools/check-records.ts`.
They cover vector validation, text edits retaining ink, older image attachment
lists, v1 chunk reads and writes, preservation of unrelated original fields, and the
spaces around an inserted time.

## Attribution

Ported from the original Breeze sources, read-only:

- `src/apps/diary_records.zi` - record keys, chunking, entry parsing and
  byte validation (`DiaryRecordRead`, `DiaryMediaParse`).
- `apps/diary/src/native/diary_achievements.zi` - day qualification
  (`DiaryEntryOf`, `AchievementDiaryPhoto`, `DiaryWrittenDays`).
- `apps/diary/src/native/diary_markdown.zi` - photo embed parsing and the
  file name and library place rules (`DiaryEmbedAt`, `DiaryFileNameValid`,
  `DiaryLibraryPathValid`).
- Ziran `std/json_scan.zi` and the media library's `MediaPlaceHash` - JSON
  and place scanning rules.

Persisted identifiers, wire bytes and the day JSON format are preserved
unchanged; released versions keep reading the same records.

## Record format (v1, unchanged)

- `cell.diary.file.NAME` carries an entry. A day document
  (`YYYY-MM-DD.json`) syncs its bytes as lowercase hex chunks beside the
  entry, `cell.diary.chunk.HASH.N` (1024 bytes of payload per chunk), and
  becomes readable only when all chunks and its hash validate. Its manifest
  is `{"hash":"<64 hex>","count":<chunks>,"size":<bytes>}`.
- A media entry is `{"hash":"<64 hex>","size":<bytes>}`, optionally with
  `"blob"` and `"key"` (a sealed copy's SHA-256 and its key) or `"photo"`.
  Pre-copy photo records also used `"count"` with the same original hex chunks.
  The `.json` suffix distinguishes the day file. When an Entity photo owns the
  media hash, its availability or tombstone controls the attachment.
- A day document is `{"version":1,"date":"YYYY-MM-DD","text":"...",
  "photos":[{"file":"...","name":"..."}]}`. The text is the entry, in
  Markdown; `photos` lists the Diary files
  older versions show below the entry. A real edit refreshes this compatibility
  list from the remaining Diary-file embeds, so deleting a photo stays deleted.
- Optional `handwriting` contains original pen geometry as an array of
  `{width,height,paths}`. Paths contain bounded SVG move/line/quadratic geometry
  only. `diaryInkSvg` exports those paths as SVG; the editor renders them with
  `currentColor`, independent of the editable transcription. Ordinary text
  saves preserve this field.

## API (`records.ts`)

```ts
export function diaryDays(
  files: Record<string, string>,
  mediaExists: (hash: string) => boolean
): number[];

export function diaryDay(
  files: Record<string, string>,
  day: number
): string | undefined;

export function diaryEntryText(document: string, day: number): string | undefined;
```

- `files` maps full record keys (`cell.diary.file.NAME`,
  `cell.diary.chunk.HASH.N`) to their decrypted values, one account's scope.
- `mediaExists(hash)` plays the original library check: it answers whether
  the account's media library holds the photo with this SHA-256 (a valid,
  untrashed item). Diary-file photos qualify from their own record entry.
- `diaryDays` answers every day with a real entry - authored text, valid pen
  geometry or a valid photo - oldest first, as civil `YYYYMMDD` numbers. Days whose document
  does not verify or does not qualify are left out; broken or missing media
  does not qualify.
- `diaryDay` answers the day's verified JSON document bytes as text, or
  `undefined` when the day is not a civil date, the record is missing or the
  chunks, size or hash do not validate. Verification is byte-level only;
  whether the document is a well-formed, qualifying entry is `diaryDays`'
  question.
- `diaryEntryText` answers the validated entry text of a day document, the
  original editor's Load path: one complete JSON value whose first version is
  1, whose first date names the day, whose `photos` value is a valid array
  with each row naming a valid Diary file and a string name, and whose `text`
  is a string. `undefined` when any check fails.

## Files

- `records.ts` - the public API, record reading and day qualification.
- `json.ts` - byte-level JSON scanning ported from `std/json_scan.zi` (the
  original's grammar, first-match members and decoded byte limits).
- `embeds.ts` - Diary embed parsing and the file name, library place and
  hash rules from `diary_markdown.zi` and `media_store.zi`.
- `changes.ts` - day modifications and content-addressed chunk generation.
- `library.ts` - account photo metadata and deletion precedence.
- `gallery.ts` - the day gallery, deduplication and caret-relative insertion.
- `attachments.ts` - download and replica plans for original photo records.
- `photo.ts` - scoped download, verification and display lifecycle.
- `preview.ts` - the paginated Markdown and photo presentation.
- `view.tsx` and `editor.tsx` - the day editor, autosave and gallery.
  Edits update the live draft immediately. Routine standalone sync polling and
  photo reference scans resume after 350 ms of quiet. Autosave waits two
  seconds from the latest edit; the draft is written at most two seconds
  after the first change it does not hold. Leaving an entry still requests a
  save.
- `drafts.ts` - the open day's draft record and how a draft is recovered. Before a
  version is saved, a draft on disk is brought up to date, so it is never older.
  `tools/check-draft.ts` and `tools/check-draft-days.ts` test this without a
  display, the second with a kill after every write to storage.
- `account.ts` - Diary's account-scoped replica and durable outbox.
- `links.ts` - the Diary provider used by the editor and the link service.
- `standalone.ts` and `journal.tsx` - shared account selection, signed sync,
  migration service and journal view.
- `app.tsx` and `embedded.tsx` - standalone and embedded entry points.

## Portable editor regression

Functional editor checks use the production entry point as one portable image,
executed through the shared runner. From the Diary checkout, keep the image in
the project's normal `build/` directory and launch it on a private test display.
Give it folders, a display and a network of its own:

```sh
../../ziran/ziran/ziran build app.tsx --target zx -o build/diary.zx
../../ziran/ziran/tools/private-app ../../ziran/ziran/ziran run build/diary.zx
```

Use an isolated test journal for typing, autosave, process restart and day
navigation checks. On Android, functional checks require an SDK with the explicit
runner-execution APK mode:

```sh
ZIRAN_ANDROID_EXECUTION=runner ZIRAN_ANDROID_VERSION_CODE=10 android/build.sh build
```

Check the installed version before choosing the version code; never downgrade
or replace an owner's journal data. The APK keeps Diary's canonical package,
manifest, signer, icon and assets. Functional checks compile no per-app LLVM.
Native/AOT compiler correctness and performance measurements use their explicit
AOT build separately. If the SDK lacks runner execution, report that missing
capability and stop.

The existing `tools/check-editor.py` requires the native linker hooks supplied
by `tools/editor-cc.sh`. Its automation must be ported to the shared runner
before it can verify the portable image. Missing hooks are an error; do not
compile a native app to run the functional check. The retained instrumented
`returns` case uses `tools/paragraph-returns.h`, which Inner Breeze links into its embedded
journal check (`tests/check-diary-ime.sh` there). It pastes 47 wrapped lines and
a long closing paragraph, then adds three paragraph breaks mid-word in a middle
paragraph, a few words before the end and at the very end, and removes each
with Backspace. Desktop keys use the X11 key entry. The input-method round
grows a composition, commits it with a newline, adds one Enter key and one
committed newline, and forwards Backspace at offset zero, as the Android host
does. Every step checks the focused paragraph, caret, whole document and the
visible caret line. Placing the caret and input-method edits may use the
Android host's own caret scroll; desktop keys may not. `tools/journal_outbox.py`
checks the journal queued for sync, including every version still in the
outbox. Edits at one target stay inside the two-second autosave window.
Restored text is not saved again. No paragraph break or partial composition
is ever saved; the input-method round may save only at the pause between
targets, and saves its final text once. `tools/check-typing-save.py` types
without a pause for 30 seconds, kills the portable image hard, starts it again
and requires everything typed up to three seconds before (two for the draft,
one for keys still queued) in the journal; `--kill-rounds N` kills it around
its first and second draft write instead.
`../../ziran/ziran/tools/private-app python3 -B tools/check-signed-in.py
$PWD/build/diary-window` starts the app with a synthetic account and a private
node. It types and closes the window at once, also without a connection, or
minimizes it and kills the app two seconds later. The words must be there after a
restart and on another device. It needs `build/photo-sync-device` and
`build/sync-pause-device`.
`../../ziran/ziran/tools/private-app ../../ziran/ziran/ziran run tools/check-draft.ts` checks draft
recovery, synced versions, emptied days and the account-scoped draft document.
