import { t } from "./locale";
import { DiaryDayNotices, DiaryDayTools, DiaryDayView } from "./view";
import type { DiaryLabels } from "./view";

function editorLabels(locale: number): DiaryLabels {
  return {
    locale,
    entry: t(locale, "habit_link_diary"),
    undo: t(locale, "diary_undo"),
    redo: t(locale, "diary_redo"),
    spelling: t(locale, "diary_check_spelling"),
    time: t(locale, "diary_insert_time"),
    attachment: t(locale, "diary_attach_photo"),
    gallery: t(locale, "diary_gallery"),
    insertPhoto: t(locale, "diary_gallery_insert"),
    emptyGallery: t(locale, "diary_gallery_empty"),
    back: t(locale, "back_button"),
    next: t(locale, "next_button"),
    retry: t(locale, "diary_retry"),
    close: t(locale, "close_button"),
    unavailable: t(locale, "diary_photo_unavailable"),
    photo: t(locale, "diary_photo"),
    removePhoto: t(locale, "diary_photo_remove"),
    photoRemoved: t(locale, "diary_photo_removed"),
    adding: t(locale, "diary_photos_adding"),
    smaller: t(locale, "diary_photos_smaller"),
    cancel: t(locale, "cancel_button"),
    photoProblem: (problem) =>
      t(
        locale,
        problem === "format"
          ? "diary_photo_format"
          : problem === "storage"
            ? "diary_storage_full"
            : "diary_photo_failed"
      ),
    error: (status: string) =>
      t(locale, status === "conflict" ? "diary_conflict" : "results_write_failed")
  };
}

export function DiaryTools(props: { locale: () => number }) {
  return <DiaryDayTools labels={editorLabels(props.locale())} />;
}

export function DiaryEditor(props: { locale: () => number }) {
  return <DiaryDayView labels={editorLabels(props.locale())} />;
}

export function DiaryNotices(props: { locale: () => number }) {
  return <DiaryDayNotices labels={editorLabels(props.locale())} />;
}
