import type { PhotoDownload } from "./attachments";
import type { DiaryGalleryItem } from "./gallery";
import { startDiaryPhoto } from "./photo";
import type { PhotoAccess } from "./photo";
import { photosKept } from "ziran/files/photos";
import { Platform } from "ziran/react/native";
import { saveChosenPhotos, type NewPhoto } from "./adding";
import type { PhotoFiles } from "./photo-files";
import {
  discardDiaryDraft,
  followDiaryDraftWrite,
  openDiaryDay,
  recoverDiaryDraft
} from "./view";
import type { DiaryDraftSlot } from "./view";
import { recoveredDiaryText, storedDiaryText } from "./drafts";
import type { DiaryDraft } from "./drafts";
import { sameDiaryEntry } from "./records";
import { diaryId, diarySource } from "./account";
import type { DiaryWrite } from "./account";
import type { Status } from "ziran/rpc/reply";
import type { LinkOpen, LinkProvider, LinkRead } from "ziran/app/links";

export interface DiaryLink {
  read: () => LinkRead;
  day: (date: number) => { status: Status; document: string };
  save: (date: number, base: string, text: string) => DiaryWrite;
  draft?: () => DiaryDraft | undefined;
  writeDraft?: (draft: DiaryDraft) => DiaryWrite;
  removeDraft?: () => DiaryWrite;
  dayPhotos?: (date: number, text: string) => DiaryGalleryItem[];
  photoDownload?: (destination: string, preview: boolean) => PhotoDownload | undefined;
  photoFiles?: PhotoFiles;
  photoRoot?: () => string | undefined;
  addPhotos?: (
    date: number,
    items: NewPhoto[]
  ) => { result: DiaryWrite; embeds: string[] };
  removePhoto?: (hash: string) => DiaryWrite;
}

function viewWrite(result: DiaryWrite): string | (() => string) {
  if (typeof result === "string") {
    return result as string;
  }
  const poll = result as () => string;
  return poll;
}

export function diaryLinkProvider(
  journal: DiaryLink,
  current: () => boolean,
  changed: () => void,
  request: () => void,
  photos?: PhotoAccess,
  onOpen?: () => void
): LinkProvider & { refreshOpen: () => void } {
  let refreshOpen = () => {};
  function open(link: LinkOpen, refresh: boolean): Status {
    if (!current()) {
      return "unavailable";
    }
    if (link.source !== diarySource || link.id !== diaryId) {
      return "invalid";
    }
    const saved = journal.day(link.local_date);
    if (saved.status !== "ok" && saved.status !== "missing") {
      return saved.status;
    }
    let base = saved.document;
    const download = journal.photoDownload;
    const list = journal.dayPhotos;
    const add = journal.addPhotos;
    const drop = journal.removePhoto;
    const folder = journal.photoRoot;
    const persist = journal.photoFiles?.persist;
    const canKeep = Platform.OS === "web" ? persist !== undefined : photosKept();
    const openPhoto =
      download === undefined
        ? undefined
        : (destination: string, preview: boolean, edge: number) => {
            const plan = current() ? download(destination, preview) : undefined;
            return plan === undefined || (edge > 0 && plan.size > 5 * 1024 * 1024)
              ? undefined
              : startDiaryPhoto(plan, photos, current, edge);
          };
    function savedResult(status: Status | "pending"): Status | "pending" {
      if (status === "ok") {
        base = journal.day(link.local_date).document;
        changed();
        request();
      }
      return status;
    }
    const opened = openDiaryDay(
      link.local_date,
      saved.document,
      (text) => {
        if (!current()) {
          return "unavailable";
        }
        const result = journal.save(link.local_date, base, text);
        if (typeof result === "string") {
          return savedResult(result as Status);
        }
        const poll = result as () => Status | "pending";
        return () => savedResult(poll());
      },
      openPhoto,
      openPhoto === undefined || list === undefined
        ? undefined
        : (text) => (current() ? list(link.local_date, text) : []),
      refresh,
      draftSlot(link.local_date),
      !canKeep || add === undefined || folder === undefined
        ? undefined
        : () => {
            const root = current() ? folder() : undefined;
            return root === undefined
              ? undefined
              : {
                  root,
                  save(items) {
                    return saveChosenPhotos(items, persist, current, () => {
                      const added = add(link.local_date, items);
                      return { result: viewWrite(added.result), embeds: added.embeds };
                    });
                  }
                };
          },
      drop === undefined
        ? undefined
        : (hash) => {
            const result = current() ? viewWrite(drop(hash)) : "unavailable";
            if (typeof result === "string") {
              request();
              return result;
            }
            return () => {
              const status = result();
              if (status === "ok") {
                changed();
                request();
              }
              return status;
            };
          }
    );
    if (!opened) {
      return "failed";
    }
    if (!refresh) {
      recover(link.local_date, saved.document);
    }
    // Rebind the save callback to the downloaded document as well as updating
    // the displayed text. An unchanged day keeps its cursor and undo history.
    refreshOpen = () => {
      const next = journal.day(link.local_date);
      if (
        (next.status === "ok" || next.status === "missing") &&
        next.document !== base
      ) {
        // A sync acknowledgement may rewrite metadata without changing the
        // editor. Advance the save base without disturbing composition or undo.
        if (sameDiaryEntry(base, next.document, link.local_date)) {
          base = next.document;
        } else {
          open(link, true);
        }
      }
    };
    if (!refresh && onOpen !== undefined) {
      onOpen();
    }
    return "ok";
  }

  function draftSlot(date: number): DiaryDraftSlot | undefined {
    const write = journal.writeDraft,
      remove = journal.removeDraft;
    if (write === undefined || remove === undefined) {
      return undefined;
    }
    return {
      write: (text: string, known: string[]) =>
        current() ? viewWrite(write({ date, text, known })) : "unavailable",
      remove: () => (current() ? viewWrite(remove()) : "unavailable")
    };
  }

  // A draft newer than the stored version becomes a normal version. A day
  // other than the open one is saved directly; the open day shows the text.
  function recover(opened: number, document: string) {
    const read = journal.draft,
      remove = journal.removeDraft;
    const draft = read === undefined ? undefined : read();
    if (draft === undefined || remove === undefined) {
      return;
    }
    const other = draft.date !== opened;
    const day = other ? journal.day(draft.date) : { status: "ok", document };
    if (day.status !== "ok" && day.status !== "missing") {
      return;
    }
    const stored = storedDiaryText(day.document, draft.date);
    if (stored === undefined) {
      return;
    }
    const value = recoveredDiaryText(draft, stored);
    if (!other) {
      if (value === undefined) {
        discardDiaryDraft();
      } else {
        recoverDiaryDraft(value);
      }
      return;
    }
    const saving =
      value === undefined
        ? "ok"
        : viewWrite(journal.save(draft.date, day.document, value));
    followDiaryDraftWrite(saving, (status) => {
      if (status !== "ok") {
        return status;
      }
      changed();
      request();
      return viewWrite(remove());
    });
  }

  return {
    id: "diary",
    source: diarySource,
    read: journal.read,
    open: (link) => open(link, false),
    refreshOpen: () => refreshOpen()
  };
}
