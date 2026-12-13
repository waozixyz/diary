import type { PhotoDownload } from "./attachments";
import type { DiaryGalleryItem } from "./gallery";
import { startDiaryPhoto } from "./photo";
import { openDiaryDay } from "./view";
import { sameDiaryEntry } from "./records";
import { diaryId, diarySource } from "./account";
import type { DiaryWrite } from "./account";
import type { BoundSession } from "ziran/mesh/login";
import type { Status } from "ziran/rpc/reply";
import type { LinkOpen, LinkProvider, LinkRead } from "waozi/habits/links";

export interface DiaryLink {
  read: () => LinkRead;
  day: (date: number) => { status: Status; document: string };
  save: (date: number, base: string, text: string) => DiaryWrite;
  dayPhotos?: (date: number, text: string) => DiaryGalleryItem[];
  photoDownload?: (destination: string, preview: boolean) => PhotoDownload | undefined;
}

export function diaryLinkProvider(
  journal: DiaryLink,
  current: () => boolean,
  changed: () => void,
  request: () => void,
  session?: () => BoundSession | undefined,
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
    const openPhoto =
      download === undefined
        ? undefined
        : (destination: string, preview: boolean, edge: number) => {
            const plan = current() ? download(destination, preview) : undefined;
            return plan === undefined ||
              (session === undefined && plan.replica === undefined) ||
              (edge > 0 && plan.size > 5 * 1024 * 1024)
              ? undefined
              : startDiaryPhoto(plan, session ?? (() => undefined), current, edge);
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
      refresh
    );
    if (!opened) {
      return "failed";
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

  return {
    id: "diary",
    source: diarySource,
    read: journal.read,
    open: (link) => open(link, false),
    refreshOpen: () => refreshOpen()
  };
}
