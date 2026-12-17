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

The settings button opens toolbar configuration. Each tool can be hidden or
shown; drag its handle vertically or use the up/down buttons to reorder it.
Settings persist on the device and can be reset. Embedded hosts can pass a third
`DiaryHostLists` argument to `createEmbeddedDiary`: `read()` supplies the current
scope's printable lists (`title`, `items` with `text` and `checked`), and `open()`
opens the host's existing Lists view. Hosts must clear their list selection when
the journal scope changes.

Text saves after 750 ms of idle time and before day navigation. Typing
continues during pending writes. Navigation waits for those edits to save.
A failed save keeps the current entry and offers Retry.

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
hidden. The account scope must match the Entity selection in the host's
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

## Development

Use the current C Ziran checkout. From its root, restore the exact package
closure in Diary's lock and check and build the app:

```sh
(cd ../waozi/diary && ../../ziran/ziran install)
node_modules/.bin/tsc -p ../waozi/diary/tsconfig.json
./ziran check ../waozi/diary/app.tsx
./ziran build ../waozi/diary/app.tsx -o ../waozi/diary/build/diary.zx
./ziran build ../waozi/diary/app.tsx --target native -o ../waozi/diary/build/diary
sh ../waozi/diary/android/build.sh build
```

Launch `../waozi/diary/build/diary` directly. The Android command produces
`../waozi/diary/build/diary.apk` and `diary.symbols.zip` in the same flat
directory. It uses debug signing by default. Set `ZIRAN_ANDROID_ABIS=x86_64`
for an x86_64 emulator build or list additional ABIs in that variable.
When testing staged packages, point `ZIRAN_REGISTRY` at the coordinated registry
that serves the artifacts in the lock.
Use `../../ziran/ziran update` from the Diary directory when intentionally
refreshing its lock.

The review-decision checks also run without a display or camera:
`../../ziran/ziran run tools/check-scan-review-headless.ts` from this directory.
They check explicit append/replace decisions, save-once behavior, conflicts,
unsaved review protection and scope changes.

The native scan-storage regression runs against isolated journals and a private
Xvfb display. Build `tools/check-scan-storage.tsx` with `ziran build --target native`
to a temporary path, then run `python3 tools/check-scan-storage.py PATH`.
It checks date validation, durable save/read, stale-review conflicts, and journal
isolation when switching scopes, plus bounded vector geometry, markup rejection,
vector-only entries and preservation during text edits. It does not exercise a
physical camera or OCR.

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
  `currentColor`, independent of the editable OCR transcription. Ordinary text
  saves preserve this field. Scan writes replace the reviewed geometry explicitly
  and use the same expected document and account scope checks as text writes.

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
- `account.ts` - Diary's account-scoped replica and durable outbox.
- `links.ts` - the Diary provider used by the editor and the link service.
- `standalone.ts` and `journal.tsx` - shared account selection, signed sync,
  migration service and journal view.
- `app.tsx` and `embedded.tsx` - standalone and embedded entry points.

## Paper and capture

The configure icon sits beside the date selector. Its panel controls toolbar
visibility and order with icon buttons and drag handles; Camera starts hidden.
Printing opens from this panel and does not occupy a toolbar slot.
Those device preferences use the `diary` namespace and contain no journal content.

`paper.tsx` supplies the current readable scope to `waozi/printing/embedded`.
Printing owns the date range, days per page, ruling, moon icons, cover, independent
booklet parts, previews and output. Diary starts with January 2027 and two days per
A5 page. Its optional host Lists adapter provides lists and habits from that host's
current account; Diary does not open a second record store for them.

`scan-capture.ts` owns camera and OCR provider lifetimes. `scan.ts` keeps the camera
open between pages and holds one review per detected date block. Dates can be
corrected before saving. Existing entries require an explicit Append or Replace
choice, and a concurrent change keeps the review open until its base is refreshed.
Moving on or closing asks before discarding unsaved reviews. An account change
closes capture and clears the review.

`standalone.ts` validates each scan read and write against the selected journal's
scope revision and the exact reviewed document. It finishes a started outbox write
even if the review closes. OCR text and bounded original pen geometry are separate
document fields; correcting the text does not replace handwriting with a font.
Recognition failures stay visible and do not save an invented entry.
The bundled English printed-text model detects readable ISO dates and full
English date headings such as `Wednesday, 23 December 2026`; handwriting
transcription can be incomplete and must be reviewed. Capture does not correct
perspective. Without original template metadata, printed labels and prefilled
task text below a date can remain in the extracted pen geometry. Long horizontal
pen strokes and small drawn squares can resemble ruling or empty checkboxes.
