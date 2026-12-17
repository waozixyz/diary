import { createPrintSession, PrintPanel } from "waozi/printing/embedded";
import type { DiaryPrintList } from "./lists";
import { t } from "./locale";

/** Printing owns templates, imposition, parts, preview and output. */
export function createDiaryPaper(
  current: () =>
    | {
        id: string;
        lists: DiaryPrintList[];
        habits?: DiaryPrintList[];
        entry?: (date: number) => string | undefined;
      }
    | undefined,
  locale: () => number,
  kind: "diary" | "lists" = "diary"
) {
  return createPrintSession(
    () => {
      const source = current();
      return source === undefined
        ? undefined
        : {
            kind,
            id: source.id,
            title: kind === "diary" ? "Diary" : t(locale(), "diary_lists"),
            lists: source.lists,
            habits: source.habits,
            entry: kind === "diary" ? source.entry : undefined,
            range: { start: "2027-01-01", end: "2027-01-31" }
          };
    },
    { locale }
  );
}

export function PaperPanel(props: { session: ReturnType<typeof createDiaryPaper> }) {
  return <PrintPanel session={props.session} />;
}
