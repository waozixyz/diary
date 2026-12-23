import {
  cancelSpelling,
  checkSpelling,
  spellingBusy,
  spellingDialog,
  spellingFrame,
  spellingWaiting,
  spellingStatus
} from "./spelling";
import { SpellingPanel } from "./spelling-dialog";
import { diaryInk } from "./handwriting";
import type { DiaryInk } from "./handwriting";
import { HandwritingView } from "./handwriting-view";
import { toolbarOrder, toolbarEnabled } from "./toolbar";
import { bounds, focus, readData, signal, viewport, writeData } from "ziran";
import type { Element } from "ziran";
import { photosKept } from "ziran/files/photos";
import { onWindowState } from "ziran/react/window-state";
import { clockText, localMinute, now } from "ziran/time/time";
import { spacedTime } from "./clock";
import { Snackbar } from "ziran/mui/snackbar";
import { encodeUtf8 } from "ziran/text/utf8";
import {
  RichEditor,
  richEditorCommand,
  richEditorHistory,
  richEditorState
} from "ziran/ui/rich-editor";
import { diaryEmbedLine, diaryEntryMarkdown } from "./gallery";
import { embedAt } from "./embeds";
import { DiaryIcon } from "./icon";
import type { DiaryIconName } from "./icon";
import type { DiaryGalleryItem } from "./gallery";
import {
  diaryDayEntry,
  diaryPhotoLines,
  diaryPhotoReferences,
  withoutDiaryPhoto
} from "./records";
import type { DiaryPhotoReference } from "./records";
import type { DiaryPhoto } from "./photo";
import { startAddingPhotos } from "./adding";
import {
  PhotoViewer,
  closeViewer,
  openViewer,
  viewerBusy,
  viewerFrame
} from "./viewer";
import type { PhotoAdding, PhotoProblem, PhotoTarget } from "./adding";
import "./view.css";
import { diaryTextHash } from "./drafts";

type SaveResult = string | (() => string);
type SaveDay = (text: string) => SaveResult;
type OpenPhoto = (
  destination: string,
  preview: boolean,
  edge: number
) => DiaryPhoto | undefined;
type ListDayPhotos = (text: string) => DiaryGalleryItem[];
type OpenPhotoTarget = () => PhotoTarget | undefined;
export interface DiaryDraftSlot {
  write: (text: string, known: string[]) => SaveResult;
  remove: () => SaveResult;
}
let saveDay: SaveDay | undefined;
let openPhoto: OpenPhoto | undefined;
let listDayPhotos: ListDayPhotos | undefined;
let photoTarget: OpenPhotoTarget | undefined;
let dropPhoto: ((hash: string) => SaveResult) | undefined;
let pendingSave: (() => string) | undefined;
let pendingText = "";
let savedText = "";
const handwriting = signal<DiaryInk[]>([]);
const autosaveDelay = 2000;
const editQuietPeriod = 350;
// A version is saved after a two second pause, on leaving and on changing
// the day. While typing goes on, a draft of the open day is written at most
// two seconds after the first change it does not hold yet; it is removed once
// a version holds the same text. A draft is brought up to date before a version
// is saved, so that a draft on disk is never older than the version beside it.
let saveAt = 0;
let editedAt = 0;
let draftAt = 0;
let draftSlot: DiaryDraftSlot | undefined;
let draftStored = false;
/** What the draft on disk holds, where this view wrote it. */
let draftText: string | undefined;
let draftRemoveDue = false;
let draftOp: (() => string) | undefined;
let draftThen: ((status: string) => SaveResult) | undefined;
let checkPhotoLines = false;

// Keep the live draft current. Only background work waits for a typing pause.
export function diaryEditing(): boolean {
  if (!editedAt) return false;
  const since = Date.now() - editedAt;
  return since >= 0 && since < editQuietPeriod;
}

let dayOpened = false;
let photoLines = "";
const galleryAvailable = signal(false);

// Listing photos verifies the selected account and may read the journal.
// Only a new entry, a changed embed or a sync can affect this toolbar action.
export function refreshDiaryGallery() {
  galleryAvailable.value =
    listDayPhotos !== undefined && listDayPhotos(text.value).length > 0;
  retryInlinePhotos();
}

let saved: DiaryPhotoReference[] = [];
const date = signal(0),
  text = signal(""),
  problem = signal(""),
  photoMissing = signal(false),
  saving = signal(false);
const references = signal<DiaryPhotoReference[]>([]),
  galleryPage = signal(0);
const dayGallery = signal<DiaryGalleryItem[] | undefined>(undefined);
const gallerySize = 6;
const thumbnailEdge = 240;
const addingPhotos = signal<"" | "choosing" | "preparing">("");
const photoProblem = signal<PhotoProblem>("");
const smallerNotice = signal(false);
const smallerSeen = "photos-smaller-v1";
let adding: PhotoAdding | undefined;
let nextAdding = 0;
const addingInterval = 100;
let galleryThumbs: (DiaryPhoto | undefined)[] = [];
let nextThumb = 0;
let editorState = richEditorState();

/** Put the time in the entry, with a space where it would touch other text. */
function insertTime() {
  const before = text.value;
  const time = clockText(localMinute(now()) - 1);
  if (!richEditorCommand(editorState, "insert", "**" + time + "**")) return;
  const spaced = spacedTime(before, text.value, time);
  if (spaced !== undefined && richEditorCommand(editorState, "undo"))
    richEditorCommand(editorState, "insert", spaced);
}

/** A photo taken out of the open entry; the person can still take that back. */
interface RemovedPhoto {
  destination: string;
  before: string;
  after: string;
}
const removedPhoto = signal<RemovedPhoto | undefined>(undefined);
// Photos to give up once the entry is stored without them.
let givingUp: string[] = [];
let givingUpWrite: (() => string) | undefined;

function removePhoto(destination: string) {
  forgetRemoved();
  const before = text.value;
  const after = withoutDiaryPhoto(before, destination);
  if (after === before) {
    return;
  }
  richEditorCommand(editorState, "replaceAll", after);
  leaveEntry();
  removedPhoto.value = { destination, before, after };
  persist();
}

// A photo that failed keeps its Retry button; pressing around it does nothing.
function showPhoto(markdown: string): boolean {
  const photo = diaryPhotoReferences(markdown, [])[0];
  if (photo === undefined) {
    return false;
  }
  const inline = inlinePhotos.find((item) => item.destination === photo.destination);
  if (inline !== undefined && !photoFailed(inline)) {
    openViewer(photo.destination, photo.name, (small) =>
      openPhoto?.(photo.destination, small, 0)
    );
  }
  return true;
}

// Without this a phone would open its keyboard, or the cursor's block its source.
function leaveEntry() {
  richEditorCommand(editorState, "leave");
  focus("diary-photos");
}

function takeBackPhoto() {
  const photo = removedPhoto.value;
  removedPhoto.value = undefined;
  if (photo === undefined) {
    return;
  }
  if (text.value === photo.after) {
    richEditorCommand(editorState, "replaceAll", photo.before);
  } else {
    const line = diaryEmbedLine(photo.destination, "");
    if (line !== undefined) {
      richEditorCommand(editorState, "insertBlock", line);
    }
  }
  leaveEntry();
  persist();
}

// Only photos of the library have a record that can go to the trash.
function forgetRemoved() {
  const photo = removedPhoto.value;
  removedPhoto.value = undefined;
  if (photo !== undefined && photo.destination.slice(0, 7) === "photos/") {
    givingUp.push(photo.destination.slice(18, 82));
  }
}

function giveUpPhotos(): boolean {
  if (givingUpWrite !== undefined) {
    if (givingUpWrite() !== "pending") {
      givingUpWrite = undefined;
    }
    return false;
  }
  if (
    givingUp.length === 0 ||
    dropPhoto === undefined ||
    pendingSave !== undefined ||
    text.value !== savedText
  ) {
    return false;
  }
  const result = dropPhoto(givingUp.pop() ?? "");
  givingUpWrite = typeof result === "string" ? undefined : result;
  return true;
}

interface InlinePhoto {
  destination: string;
  image: DiaryPhoto | undefined;
  attempted: boolean;
  noticed: boolean; // this attempt has failed
  failedAt: number; // when it first failed, or 0
  reported: boolean;
  elements: string[];
}

function photoFailed(photo: InlinePhoto): boolean {
  return (
    photo.attempted && (photo.image === undefined || photo.image.status() === "failed")
  );
}

let inlinePhotos: InlinePhoto[] = [];
const missingDelay = 15000;

// A photo can become available after its entry: another device still uploads it, or it
// comes back from the trash.
function retryInlinePhotos() {
  for (let index = 0; index < inlinePhotos.length; index++) {
    const photo = inlinePhotos[index];
    if (photoFailed(photo) && photo.noticed) {
      photo.image?.close();
      photo.image = undefined;
      photo.attempted = false;
      dayOpened = true;
    }
  }
}

function closeInlinePhotos() {
  for (let index = 0; index < inlinePhotos.length; index++) {
    inlinePhotos[index].image?.close();
  }
  inlinePhotos = [];
}

function updateInlinePhotos() {
  const next: InlinePhoto[] = [];
  const photos = references.value;
  for (let index = 0; index < photos.length; index++) {
    let retained: InlinePhoto | undefined;
    for (let previous = 0; previous < inlinePhotos.length; previous++) {
      if (inlinePhotos[previous].destination === photos[index].destination) {
        retained = inlinePhotos[previous];
        break;
      }
    }
    next.push(
      retained ?? {
        destination: photos[index].destination,
        image: undefined,
        attempted: false,
        noticed: false,
        failedAt: 0,
        reported: false,
        elements: []
      }
    );
  }
  for (let previous = 0; previous < inlinePhotos.length; previous++) {
    let retained = false;
    for (let index = 0; index < next.length; index++) {
      retained = retained || next[index] === inlinePhotos[previous];
    }
    if (!retained) {
      inlinePhotos[previous].image?.close();
    }
  }
  inlinePhotos = next;
}

function frameInlinePhotos(): boolean {
  const open = openPhoto;
  if (open === undefined) {
    return false;
  }
  let changed = false;
  let inProgress = 0;
  const height = viewport().height;
  for (let index = 0; index < inlinePhotos.length; index++) {
    const entry = inlinePhotos[index];
    let visible = false;
    for (let position = 0; position < entry.elements.length; position++) {
      const box = bounds(entry.elements[position]);
      visible =
        visible || (box !== undefined && box.y < height && box.y + box.height > 0);
    }
    if (!visible) {
      if (entry.image !== undefined) {
        entry.image.close();
        entry.image = undefined;
        entry.attempted = false;
        changed = true;
      }
      continue;
    }
    if (entry.image !== undefined) {
      changed = entry.image.frame() || changed;
      const status = entry.image.status();
      if (status === "fetching" || status === "decoding") {
        inProgress++;
      }
    } else if (!entry.attempted && inProgress < 2) {
      entry.attempted = true;
      entry.noticed = false;
      entry.image = open(entry.destination, true, 0);
      inProgress++;
      changed = true;
    }
    if (photoFailed(entry) && !entry.noticed) {
      entry.noticed = true;
      entry.failedAt = entry.failedAt === 0 ? Date.now() : entry.failedAt;
      // Syncs try again by themselves before a message says that it is missing.
      if (!entry.reported && Date.now() - entry.failedAt >= missingDelay) {
        entry.reported = true;
        photoMissing.value = true;
      }
      changed = true;
    }
  }
  return changed;
}

function closeThumbnails() {
  for (let i = 0; i < galleryThumbs.length; i++) {
    const thumb = galleryThumbs[i];
    if (thumb !== undefined) {
      thumb.close();
    }
  }
  galleryThumbs = [];
  nextThumb = 0;
}

function frameThumbnails(): boolean {
  const gallery = dayGallery.value;
  if (gallery === undefined || openPhoto === undefined) {
    return false;
  }
  let changed = false;
  let inProgress = 0;
  for (let i = 0; i < galleryThumbs.length; i++) {
    const thumb = galleryThumbs[i];
    if (thumb !== undefined) {
      changed = thumb.frame() || changed;
      const state = thumb.status();
      if (state === "fetching" || state === "decoding") {
        inProgress++;
      }
    }
  }
  const start = galleryPage.value * gallerySize;
  while (
    inProgress < 2 &&
    nextThumb < gallerySize &&
    start + nextThumb < gallery.length
  ) {
    const item = gallery[start + nextThumb];
    const thumb =
      item.hash === "" ? undefined : openPhoto(item.destination, true, thumbnailEdge);
    galleryThumbs[nextThumb++] = thumb;
    if (thumb !== undefined) {
      inProgress++;
      changed = true;
    }
  }
  return changed;
}

function addPhotos(labels: DiaryLabels) {
  const target = adding === undefined ? photoTarget?.() : undefined;
  if (target === undefined) {
    photoProblem.value = adding === undefined ? "failed" : "";
    return;
  }
  photoProblem.value = "";
  adding = startAddingPhotos(
    { title: labels.attachment, confirm: labels.insertPhoto, cancel: labels.cancel },
    target
  );
  addingPhotos.value = adding === undefined ? "" : "choosing";
  if (adding === undefined) {
    photoProblem.value = "failed";
  }
}

/** The account has no room for a photo; it stays on this device. */
export function diaryStorageFull() {
  photoProblem.value = "storage";
}

function stopAdding() {
  adding?.cancel();
  adding = undefined;
  addingPhotos.value = "";
}

// The pictures are in the entry as soon as they are on this device.
function frameAdding(): boolean {
  const current = adding;
  if (current === undefined || Date.now() < nextAdding) {
    return false;
  }
  nextAdding = Date.now() + addingInterval;
  const shown = addingPhotos.value;
  if (!current.frame()) {
    addingPhotos.value = current.preparing() ? "preparing" : "choosing";
    return shown !== addingPhotos.value;
  }
  adding = undefined;
  addingPhotos.value = "";
  photoProblem.value = current.problem();
  const embeds = current.embeds();
  if (embeds.length > 0 && readData("diary", smallerSeen, "") === "") {
    writeData("diary", smallerSeen, "1");
    smallerNotice.value = true;
  }
  for (const destination of embeds) {
    const line = diaryEmbedLine(destination, "");
    if (line !== undefined) {
      richEditorCommand(editorState, "insertBlock", line);
    }
  }
  // Inserting puts the cursor below the photo. No keyboard should cover it.
  focus("diary-photos");
  persist();
  return true;
}

function photoBusy(photo: DiaryPhoto | undefined): boolean {
  const state = photo?.status();
  return state === "fetching" || state === "decoding";
}

/** When diaryPhotoFrame() has work again, in Date.now() milliseconds. */
export function diaryPhotoDue(): number {
  if (
    dayOpened ||
    checkPhotoLines ||
    pendingSave !== undefined ||
    spellingWaiting() ||
    viewerBusy() ||
    givingUpWrite !== undefined ||
    (givingUp.length > 0 && text.value === savedText)
  ) {
    return 0;
  }
  for (let i = 0; i < galleryThumbs.length; i++) {
    if (photoBusy(galleryThumbs[i])) {
      return 0;
    }
  }
  for (let i = 0; i < inlinePhotos.length; i++) {
    if (photoBusy(inlinePhotos[i].image)) {
      return 0;
    }
  }
  const saveDue = saveAt === 0 ? Infinity : saveAt;
  const addingDue = adding === undefined ? Infinity : nextAdding;
  return Math.min(saveDue, addingDue, draftDue());
}

/** When advanceDraft() has work again, in Date.now() milliseconds. */
function draftDue(): number {
  if (draftOp !== undefined) {
    return 0;
  }
  if (draftSlot === undefined) {
    return Infinity;
  }
  if (draftAt !== 0) {
    return draftAt;
  }
  return draftRemoveDue ? 0 : Infinity;
}

export function diaryPhotoFrame(): boolean {
  const opened = spellingFrame() || dayOpened;
  dayOpened = false;
  const embedsChanged = checkPhotoLines && !diaryEditing() && refreshPhotoLines();
  const galleryChanged = frameThumbnails();
  const inlineChanged = frameInlinePhotos();
  const photosAdded = frameAdding();
  const viewerChanged = viewerFrame();
  giveUpPhotos();
  const photoChanged =
    embedsChanged || galleryChanged || inlineChanged || photosAdded || viewerChanged;
  // Saving shows only its failures; a save that works leaves the page as it is.
  const shownProblem = problem.value;
  advanceSave();
  return opened || photoChanged || problem.value !== shownProblem;
}

// Finish a running save, or start the one that is due. Frames and edits both
// call it, so a save comes due even while queued keys keep frames waiting.
function advanceSave() {
  advanceDraft();
  if (pendingSave === undefined) {
    if (saveAt !== 0 && Date.now() >= saveAt) {
      persist();
    }
    return;
  }
  const result = pendingSave();
  if (result === "pending") {
    return;
  }
  const completed = pendingText;
  pendingSave = undefined;
  pendingText = "";
  saving.value = false;
  applySaveResult(result, completed);
  advanceSave();
}

// One draft operation at a time, so a removal never overtakes a newer draft.
function advanceDraft() {
  if (draftOp !== undefined) {
    const status = draftOp();
    if (status === "pending") {
      return;
    }
    const then = draftThen;
    draftOp = undefined;
    draftThen = undefined;
    finishDraftOp(status, then);
    if (draftOp !== undefined) {
      return;
    }
  }
  if (draftSlot === undefined) {
    return;
  }
  if (draftAt !== 0 && Date.now() >= draftAt) {
    draftAt = 0;
    if (text.value !== savedText || pendingSave !== undefined) {
      writeDraft(text.value);
      return;
    }
    // Everything the draft held was typed away again.
    draftRemoveDue = draftStored;
  }
  if (draftRemoveDue && draftAt === 0) {
    draftRemoveDue = false;
    draftStored = false;
    startDraftOp(draftSlot.remove());
  }
}

function writeDraft(value: string) {
  if (draftSlot === undefined) {
    return;
  }
  draftStored = true;
  draftText = value;
  const known = [diaryTextHash(savedText)];
  if (pendingSave !== undefined) {
    known.push(diaryTextHash(pendingText));
  }
  startDraftOp(draftSlot.write(value, known));
}

/**
 * The app goes to the background or its window closes: it may end without another frame.
 * Hand the newest text to the storage now, behind a draft write that still runs there.
 */
export function keepDiaryDraft() {
  if (draftThen !== undefined || (text.value === savedText && pendingSave === undefined)) {
    return;
  }
  if (draftStored && !draftRemoveDue && draftText === text.value) {
    return;
  }
  const earlier = draftOp;
  draftOp = undefined;
  draftAt = 0;
  draftRemoveDue = false;
  writeDraft(text.value);
  if (earlier !== undefined) {
    const newest = draftOp;
    draftOp = earlier;
    draftThen = (status) => {
      finishDraftOp(status);
      return newest ?? "ok";
    };
  }
}

onWindowState((state) => {
  if (state === "background") {
    keepDiaryDraft();
  }
});

function startDraftOp(result: SaveResult, then?: (status: string) => SaveResult) {
  if (typeof result === "string") {
    finishDraftOp(result, then);
  } else {
    draftOp = result;
    draftThen = then;
  }
}

function finishDraftOp(status: string, then?: (status: string) => SaveResult) {
  if (then !== undefined) {
    startDraftOp(then(status));
  } else if (status !== "ok") {
    problem.value = status;
  }
}

// Run a write that belongs to draft recovery in the draft queue, then `then`.
export function followDiaryDraftWrite(
  result: SaveResult,
  then: (status: string) => SaveResult
) {
  startDraftOp(result, then);
}

// Open with a draft's text and save it as a normal version. The draft is
// removed when that version is stored and nothing was typed since.
export function recoverDiaryDraft(value: string) {
  if (date.value === 0 || value === text.value) {
    return;
  }
  text.value = value;
  // The draft on disk may hold only a part of this text.
  draftStored = true;
  draftText = undefined;
  draftRemoveDue = false;
  persist();
}

// The stored version already holds the draft.
export function discardDiaryDraft() {
  draftStored = true;
  draftText = undefined;
  draftRemoveDue = true;
}

export function closeDiaryDay() {
  stopAdding();
  closeViewer();
  // Leaving the day keeps a photo that was not given up yet in the library.
  removedPhoto.value = undefined;
  givingUp = [];
  givingUpWrite = undefined;
  dropPhoto = undefined;
  photoProblem.value = "";
  photoTarget = undefined;
  handwriting.value = [];
  dayOpened = false;
  galleryAvailable.value = false;
  checkPhotoLines = false;
  photoLines = "";
  cancelSpelling();
  closeThumbnails();
  closeInlinePhotos();
  editorState = richEditorState();
  saveDay = undefined;
  openPhoto = undefined;
  listDayPhotos = undefined;
  pendingSave = undefined;
  pendingText = "";
  saving.value = false;
  saved = [];
  savedText = "";
  saveAt = 0;
  editedAt = 0;
  draftAt = 0;
  draftSlot = undefined;
  draftStored = false;
  draftRemoveDue = false;
  draftOp = undefined;
  draftThen = undefined;
  references.value = [];
  galleryPage.value = 0;
  dayGallery.value = undefined;
  date.value = 0;
  text.value = "";
  problem.value = "";
  photoMissing.value = false;
}

export function diaryDayOpen(): boolean {
  return date.value !== 0;
}

export function diaryDayDate(): number {
  return date.value;
}

export function diaryDaySaved(): boolean {
  return (
    pendingSave === undefined &&
    adding === undefined &&
    (date.value === 0 || text.value === savedText)
  );
}

export function saveDiaryDay(): boolean {
  persist();
  return diaryDaySaved();
}

export function openDiaryDay(
  day: number,
  document: string,
  save: SaveDay,
  show?: OpenPhoto,
  list?: ListDayPhotos,
  refresh = false,
  drafts?: DiaryDraftSlot,
  target?: OpenPhotoTarget,
  drop?: (hash: string) => SaveResult
): boolean {
  if (!refresh && day === date.value) {
    return day !== 0;
  }
  if (
    saving.value ||
    adding !== undefined ||
    (date.value !== 0 && text.value !== savedText)
  ) {
    return false;
  }
  const entry =
    document === "" ? { text: "", photos: [] } : diaryDayEntry(document, day);
  if (entry === undefined) {
    return false;
  }
  cancelSpelling();
  closeThumbnails();
  closeInlinePhotos();
  // Changes synced into the open day keep the cursor where it is.
  if (day !== date.value) {
    // Its version holds the draft's text; storage finishes this without the view.
    if (draftStored && date.value !== 0) {
      draftSlot?.remove();
    }
    editorState = richEditorState();
    draftStored = false;
    draftRemoveDue = false;
    draftOp = undefined;
    draftThen = undefined;
  }
  draftSlot = drafts;
  draftAt = 0;
  saveDay = save;
  openPhoto = show;
  listDayPhotos = list;
  photoTarget = photosKept() ? target : undefined;
  dropPhoto = drop;
  saved = entry.photos;
  galleryPage.value = 0;
  dayGallery.value = undefined;
  savedText = diaryEntryMarkdown(entry.text, saved);
  handwriting.value = diaryInk(document);
  saveAt = 0;
  editedAt = 0;
  text.value = savedText;
  references.value = show === undefined ? [] : diaryPhotoReferences(savedText, saved);
  updateInlinePhotos();
  problem.value = "";
  photoMissing.value = false;
  date.value = day;
  checkPhotoLines = false;
  photoLines = diaryPhotoLines(savedText);
  refreshDiaryGallery();
  dayOpened = true;
  return true;
}

/** The open day's text as it is typed. */
export function edit(value: string) {
  if (value === text.value) {
    return;
  }
  if (spellingBusy.value || spellingDialog.value || spellingStatus.value !== "") {
    cancelSpelling();
  }
  text.value = value;
  problem.value = "";
  editedAt = Date.now();
  saveAt = editedAt + autosaveDelay;
  if (draftAt === 0) {
    draftAt = editedAt + autosaveDelay;
  }
  draftRemoveDue = false;
  checkPhotoLines = openPhoto !== undefined;
  advanceSave();
}

function refreshPhotoLines(): boolean {
  checkPhotoLines = false;
  const lines = diaryPhotoLines(text.value);
  if (lines === photoLines) return false;
  photoLines = lines;
  refreshDiaryGallery();
  const items = diaryPhotoReferences(lines, saved);
  references.value = items;
  updateInlinePhotos();
  galleryPage.value = Math.min(galleryPage.value, lastGalleryPage(items.length));
  return true;
}

function lastGalleryPage(count: number): number {
  return Math.max(0, Math.ceil(count / gallerySize) - 1);
}

function changeGalleryPage(offset: number, count: number) {
  closeThumbnails();
  galleryPage.value = Math.max(
    0,
    Math.min(galleryPage.value + offset, lastGalleryPage(count))
  );
}

function toggleGallery() {
  cancelSpelling();
  closeThumbnails();
  galleryPage.value = 0;
  if (dayGallery.value !== undefined) {
    dayGallery.value = undefined;
  } else if (listDayPhotos !== undefined) {
    dayGallery.value = listDayPhotos(text.value);
    focus("diary-photos");
  }
}

function insertPhoto(item: DiaryGalleryItem) {
  if (
    dayGallery.value === undefined ||
    listDayPhotos === undefined ||
    item.hash === ""
  ) {
    return;
  }
  const source = text.value;
  const current = listDayPhotos(source);
  let available = false;
  for (let i = 0; i < current.length; i++) {
    const photo = current[i];
    if (photo.destination === item.destination && photo.hash === item.hash) {
      available = true;
      break;
    }
  }
  if (!available) {
    closeThumbnails();
    dayGallery.value = current;
    galleryPage.value = Math.min(galleryPage.value, lastGalleryPage(current.length));
    photoMissing.value = true;
    return;
  }
  const line = diaryEmbedLine(item.destination, item.name);
  if (line !== undefined && richEditorCommand(editorState, "insertBlock", line)) {
    toggleGallery();
    persist();
  }
}

function DiaryGalleryPages(props: {
  count: number;
  back: () => string;
  next: () => string;
}) {
  return (
    <div className="diary-gallery-pages" when={props.count > gallerySize}>
      <button
        className="mui-text"
        disabled={galleryPage.value === 0}
        onClick={() => changeGalleryPage(-1, props.count)}
      >
        {props.back()}
      </button>
      <button
        className="mui-text"
        disabled={galleryPage.value === lastGalleryPage(props.count)}
        onClick={() => changeGalleryPage(1, props.count)}
      >
        {props.next()}
      </button>
    </div>
  );
}

function DiaryGalleryPhoto(props: {
  item: DiaryGalleryItem;
  thumbnail: DiaryPhoto | undefined;
  insertLabel: string;
}) {
  const item = props.item;
  const source = props.thumbnail === undefined ? undefined : props.thumbnail.source();
  return (
    <button
      className="mui-text diary-gallery-photo"
      disabled={item.hash === ""}
      aria-label={props.insertLabel + " — " + item.name}
      onClick={() => insertPhoto(item)}
    >
      {source === undefined ? undefined : (
        <img className="diary-gallery-thumbnail" src={source} alt="" />
      )}
      <span>{item.name === "" && item.hash === "" ? item.destination : item.name}</span>
    </button>
  );
}

function applySaveResult(result: string, completed: string) {
  if (result === "ok") {
    savedText = completed;
    if (draftStored && completed === text.value) {
      draftRemoveDue = true;
    }
  }
  problem.value = result === "ok" ? "" : result;
}

function persist() {
  if (saveDay === undefined || pendingSave !== undefined) {
    return;
  }
  saveAt = 0;
  if (text.value === savedText) {
    return;
  }
  const source = text.value;
  const poll = saveAfterDraft(saveDay, source);
  const result = poll();
  if (result !== "pending") {
    applySaveResult(result, source);
  } else {
    pendingSave = poll;
    pendingText = source;
    saving.value = true;
    problem.value = "";
  }
}

// Bring an older draft up to date, then save the version. Advancing the draft
// queue is left to advanceDraft(), which every caller of the poll runs first.
function saveAfterDraft(save: SaveDay, source: string): () => string {
  const older = draftText;
  let due = draftStored && older !== source;
  let running: (() => string) | undefined;
  return () => {
    if (running !== undefined) {
      return running();
    }
    if (draftOp !== undefined) {
      return "pending";
    }
    if (due && draftText === older) {
      due = false;
      writeDraft(source);
      if (draftOp !== undefined) {
        return "pending";
      }
    }
    const result = save(source);
    if (typeof result === "string") {
      return result;
    }
    running = result;
    return running();
  };
}

// The toast closes after its action runs. Saving on the next frame lets another
// failure open it again.
function retrySave() {
  saveAt = Date.now();
}

function dayGalleryRows(gallery: DiaryGalleryItem[]): DiaryGalleryItem[] {
  const start = galleryPage.value * gallerySize;
  const rows: DiaryGalleryItem[] = [];
  for (let i = start; i < Math.min(start + gallerySize, gallery.length); i++) {
    rows.push(gallery[i]);
  }
  return rows;
}

export interface DiaryLabels {
  locale: number;
  entry: string;
  undo: string;
  redo: string;
  spelling: string;
  time: string;
  attachment: string;
  gallery: string;
  insertPhoto: string;
  emptyGallery: string;
  back: string;
  next: string;
  retry: string;
  close: string;
  unavailable: string;
  photo: string;
  removePhoto: string;
  photoRemoved: string;
  adding: string;
  smaller: string;
  cancel: string;
  photoProblem: (problem: PhotoProblem) => string;
  error: (status: string) => string;
}

function DiaryAction(props: {
  id: string;
  icon: DiaryIconName;
  label: string;
  disabled?: () => boolean;
  selected?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      id={props.id}
      className="mui-text diary-icon-button"
      aria-label={props.label}
      disabled={props.disabled !== undefined && props.disabled()}
      aria-pressed={props.selected}
      onClick={() => {
        if (props.onClick !== undefined) {
          props.onClick();
        }
      }}
    >
      <DiaryIcon name={props.icon} />
    </button>
  );
}

export function DiaryDayTools(props: { labels: DiaryLabels }) {
  const labels = props.labels;
  return (
    <div
      className="diary-edit-tools"
      role="toolbar"
      aria-label={labels.entry}
      when={diaryDayOpen()}
    >
      {toolbarOrder.value.filter(toolbarEnabled).map((feature) => {
        if (feature === "undo" || feature === "redo")
          return (
            <DiaryAction
              id={"diary-" + feature}
              icon={feature === "undo" ? "undo" : "redo"}
              label={feature === "undo" ? labels.undo : labels.redo}
              disabled={() =>
                !(feature === "undo"
                  ? richEditorHistory(editorState).canUndo
                  : richEditorHistory(editorState).canRedo) ||
                dayGallery.value !== undefined
              }
              onClick={() => {
                richEditorCommand(editorState, feature === "undo" ? "undo" : "redo");
              }}
            />
          );
        if (feature === "spelling")
          return (
            <DiaryAction
              id="diary-check-spelling"
              icon="spelling"
              label={labels.spelling}
              disabled={() => spellingBusy.value || dayGallery.value !== undefined}
              onClick={() =>
                checkSpelling(
                  () => text.value,
                  (corrected) => richEditorCommand(editorState, "replaceAll", corrected)
                )
              }
            />
          );
        if (feature === "time")
          return (
            <DiaryAction
              id="diary-insert-time"
              icon="time"
              label={labels.time}
              disabled={() => dayGallery.value !== undefined}
              onClick={insertTime}
            />
          );
        if (feature === "gallery") {
          // One button for photos: the gallery where a day has some, else the picker.
          if (galleryAvailable.value || dayGallery.value !== undefined) {
            return (
              <DiaryAction
                id="diary-photos"
                icon="gallery"
                label={labels.gallery}
                selected={dayGallery.value !== undefined}
                onClick={toggleGallery}
              />
            );
          }
          return photoTarget === undefined ? undefined : (
            <DiaryAction
              id="diary-photos"
              icon="photo"
              label={labels.attachment}
              disabled={() => addingPhotos.value !== ""}
              onClick={() => addPhotos(labels)}
            />
          );
        }
        return undefined;
      })}
    </div>
  );
}

function inlinePhotoBlock(
  markdown: string,
  index: number,
  labels: DiaryLabels
): Element | undefined {
  if (inlinePhotos.length === 0 || !markdown.includes("![")) {
    return undefined;
  }
  const bytes = encodeUtf8(markdown.trim());
  const embed = embedAt(bytes, 0);
  if (!embed.valid || embed.end !== bytes.length) {
    return undefined;
  }
  const photos = diaryPhotoReferences(markdown, []);
  if (photos.length !== 1) {
    return undefined;
  }
  const reference = photos[0];
  let entry: InlinePhoto | undefined;
  for (let position = 0; position < inlinePhotos.length; position++) {
    if (inlinePhotos[position].destination === reference.destination) {
      entry = inlinePhotos[position];
      break;
    }
  }
  if (entry === undefined) {
    return undefined;
  }
  const current = entry;
  const id = "diary-inline-photo-" + index;
  current.elements.push(id);
  const image = current.image;
  const source = image === undefined ? undefined : image.source();
  return (
    <figure id={id} className="diary-inline-photo">
      {source === undefined ? (
        <div className="diary-photo-placeholder">{reference.name}</div>
      ) : (
        <img src={source} alt={reference.name === "" ? labels.photo : reference.name} />
      )}
      <button
        className="mui-text"
        when={photoFailed(current)}
        onClick={() => {
          current.image?.close();
          current.image = undefined;
          current.attempted = false;
          current.failedAt = 1;
          current.reported = false;
        }}
      >
        {labels.retry}
      </button>
    </figure>
  );
}

export function DiaryDayView(props: { labels: DiaryLabels }) {
  const labels = props.labels;
  for (let index = 0; index < inlinePhotos.length; index++) {
    inlinePhotos[index].elements = [];
  }
  return (
    <section
      id="diary-day"
      className="diary-day"
      when={date.value !== 0}
      aria-label={labels.entry}
    >
      {dayGallery.value !== undefined ? (
        <div id="diary-day-gallery" className="diary-editor-scroll">
          <button
            id="diary-add-photo"
            when={photoTarget !== undefined}
            disabled={addingPhotos.value !== ""}
            onClick={() => {
              toggleGallery();
              addPhotos(labels);
            }}
          >
            {labels.attachment}
          </button>
          <p when={dayGallery.value.length === 0}>{labels.emptyGallery}</p>
          <div className="diary-gallery-items">
            {dayGalleryRows(dayGallery.value).map((item, index) => (
              <DiaryGalleryPhoto
                item={item}
                thumbnail={galleryThumbs[index]}
                insertLabel={labels.insertPhoto}
              />
            ))}
          </div>
          <DiaryGalleryPages
            count={dayGallery.value.length}
            back={() => labels.back}
            next={() => labels.next}
          />
        </div>
      ) : (
        <div className="diary-editor-scroll diary-entry-editor">
          <HandwritingView ink={handwriting.value} label={labels.entry} />
          <RichEditor
            id="diary-entry-text"
            state={() => editorState}
            value={() => text.value}
            onInput={edit}
            label={labels.entry}
            toolbar={false}
            deferNativeLayout={true}
            fill={true}
            renderBlock={(markdown: string, index: number) =>
              inlinePhotoBlock(markdown, index, labels)
            }
            onBlockPress={showPhoto}
          />
        </div>
      )}
      <PhotoViewer
        label={labels.photo}
        closeLabel={labels.close}
        removeLabel={labels.removePhoto}
        unavailable={labels.unavailable}
        onRemove={removePhoto}
      />
      <SpellingPanel locale={labels.locale} />
    </section>
  );
}

/** Outcomes of the open entry, shown even while the calendar covers its editor. */
export function DiaryDayNotices(props: { labels: DiaryLabels }) {
  const labels = props.labels;
  return (
    <div>
      <Snackbar
        id="diary-save-notice"
        open={() => problem.value !== ""}
        message={() => labels.error(problem.value)}
        closeLabel={labels.close}
        autoHideDuration={0}
        action={() => labels.retry}
        onAction={retrySave}
        onClose={() => {
          problem.value = "";
        }}
      />
      <Snackbar
        id="diary-adding-notice"
        open={() => addingPhotos.value === "preparing"}
        message={() => labels.adding}
        closeLabel={labels.close}
        autoHideDuration={0}
        action={() => labels.cancel}
        onAction={stopAdding}
        onClose={() => {}}
      />
      <Snackbar
        id="diary-photos-smaller"
        open={() => smallerNotice.value}
        message={() => labels.smaller}
        closeLabel={labels.close}
        autoHideDuration={8000}
        onClose={() => {
          smallerNotice.value = false;
        }}
      />
      <Snackbar
        id="diary-photo-removed"
        open={() => removedPhoto.value !== undefined}
        message={() => labels.photoRemoved}
        closeLabel={labels.close}
        autoHideDuration={8000}
        action={() => labels.undo}
        onAction={takeBackPhoto}
        onClose={forgetRemoved}
      />
      <Snackbar
        id="diary-photo-problem"
        open={() => photoProblem.value !== ""}
        message={() => labels.photoProblem(photoProblem.value)}
        closeLabel={labels.close}
        autoHideDuration={6000}
        onClose={() => {
          photoProblem.value = "";
        }}
      />
      <Snackbar
        id="diary-photo-notice"
        open={() => photoMissing.value}
        message={() => labels.unavailable}
        closeLabel={labels.close}
        autoHideDuration={6000}
        onClose={() => {
          photoMissing.value = false;
        }}
      />
    </div>
  );
}
