import { DiaryIcon } from "./icon";
import { signal, viewport } from "ziran";
import { LinearProgress } from "ziran/mui/linear-progress";
import type { PointerEvent, Signal } from "ziran";
import { today } from "ziran/time/time";
import type { LinkProvider } from "ziran/app/links";
import { dayName } from "./changes";
import { adjacentDay, dateTitle, DiaryCalendar, firstOfMonth } from "./calendar";
import { DiaryEditor, DiaryTools } from "./editor";
import { t } from "./locale";
import type { DiaryScope } from "./scope";
import type { DiaryHostLists } from "./lists";
import { createDiaryPaper, PaperPanel } from "./paper";
import { diaryDayEntry } from "./records";
import { ToolbarSettingsButton, ToolbarSettingsPanel } from "./toolbar";
import { openScan, closeScan, scanFrame } from "./scan";
import { ScanPanel } from "./scan-panel";
import { startDiary } from "./standalone";
import type { DiaryRuntime } from "./standalone";
import { diaryDayDate, diaryDayOpen, diaryDaySaved, saveDiaryDay } from "./view";

function wideJournal(): boolean {
  return viewport().width >= 900;
}

export interface DiarySession {
  printing: ReturnType<typeof createDiaryPaper>;
  listPrinting: ReturnType<typeof createDiaryPaper>;
  printLocale: Signal<number>;
  scanOpened: Signal<boolean>;
  scanScope: Signal<number>;
  requestScan: () => void;
  closeScanner: () => void;
  lists?: DiaryHostLists;
  diary: DiaryRuntime;
  swipe: {
    begin: (event: PointerEvent) => boolean;
    end: (event: PointerEvent) => boolean;
    cancel: () => void;
  };
  links: LinkProvider;
  dateInput: Signal<string>;
  invalidDate: Signal<boolean>;
  dayPage: Signal<number>;
  calendarOpen: Signal<boolean>;
  calendarMonth: Signal<number>;
  openDay: (date: number) => void;
  toggleCalendar: () => void;
  openDate: () => void;
  frame: () => boolean;
  service: (request: string) => string;
  serviceFrame: () => boolean;
}

export function createJournalSession(
  onOpen: () => void,
  selectedScope: (() => DiaryScope | undefined) | undefined,
  lists?: DiaryHostLists
): DiarySession {
  const diary = startDiary(onOpen, selectedScope);
  const scanOpened = signal(false),
    scanScope = signal(0);
  let scanRequested = false;
  function requestScan() {
    printing.close();
    listPrinting.close();
    scanRequested = true;
    saveDiaryDay();
  }
  function closeScanner() {
    scanRequested = false;
    scanOpened.value = false;
    closeScan();
  }
  const printLocale = signal(0);
  function paperSource(kind: string) {
    const id = diary.scopeId();
    return diary.status.value === "ok" && id !== undefined
      ? {
          id: kind + "/" + id + "/" + diary.scopeRevision.value,
          lists: lists?.read() ?? [],
          habits: lists?.habits?.(),
          entry: (date: number) => {
            const document = diary.scanRead(date, diary.scopeRevision.value);
            return document === undefined || document === ""
              ? undefined
              : diaryDayEntry(document, date)?.text;
          }
        }
      : undefined;
  }
  const printing = createDiaryPaper(
    () => paperSource("diary"),
    () => printLocale.value
  );
  const listPrinting = createDiaryPaper(
    () => paperSource("diary-lists"),
    () => printLocale.value,
    "lists"
  );
  const dateInput = signal("");
  const invalidDate = signal(false);
  const dayPage = signal(0);
  const calendarOpen = signal(false);
  const calendarMonth = signal(firstOfMonth(today()));
  let shownScope = diary.scopeRevision.value;
  let startupPending = true;
  let requestedDay = 0;

  function finishNavigation(): boolean {
    if (requestedDay === 0 || !diaryDaySaved()) {
      return false;
    }
    if (diary.open(requestedDay) !== "ok") {
      requestedDay = 0;
      return true;
    }
    calendarMonth.value = firstOfMonth(requestedDay);
    if (!wideJournal()) calendarOpen.value = false;
    requestedDay = 0;
    return true;
  }

  function openDay(date: number) {
    if (date < 10101 || date > today()) {
      return;
    }
    requestedDay = date;
    saveDiaryDay();
    finishNavigation();
  }

  let touch: { x: number; y: number; day: number; scope: number } | undefined;
  const swipe = {
    begin(event: PointerEvent) {
      touch =
        event.pointerType !== "touch" ||
        calendarOpen.value ||
        scanOpened.value ||
        scanRequested ||
        diary.status.value !== "ok"
          ? undefined
          : {
              x: event.clientX,
              y: event.clientY,
              day: diaryDayDate() || today(),
              scope: diary.scopeRevision.value
            };
      // Observe the gesture without capturing clicks or preventing editor focus.
      return false;
    },
    cancel() {
      touch = undefined;
    },
    end(event: PointerEvent): boolean {
      const start = touch;
      touch = undefined;
      if (
        !start ||
        calendarOpen.value ||
        start.scope !== diary.scopeRevision.value ||
        start.day !== (diaryDayDate() || today())
      )
        return false;
      const dx = event.clientX - start.x,
        dy = event.clientY - start.y;
      if (Math.abs(dx) < 36 || Math.abs(dx) < 1.5 * Math.abs(dy)) return false;
      openDay(adjacentDay(start.day, dx < 0 ? 1 : -1));
      return true;
    }
  };

  function toggleCalendar() {
    calendarOpen.value = !calendarOpen.value;
    if (calendarOpen.value) {
      calendarMonth.value = firstOfMonth(diaryDayDate() || today());
    }
  }

  function frame(): boolean {
    let changed = diary.frame();
    if (diary.scopeRevision.value !== shownScope) {
      shownScope = diary.scopeRevision.value;
      dayPage.value = 0;
      dateInput.value = "";
      invalidDate.value = false;
      startupPending = true;
      requestedDay = 0;
      calendarOpen.value = false;
      printing.close();
      listPrinting.close();
      closeScanner();
    }
    if (scanRequested && diaryDaySaved() && diary.status.value === "ok") {
      scanRequested = false;
      scanScope.value = diary.scopeRevision.value;
      scanOpened.value = true;
      openScan();
      changed = true;
    }
    if (scanOpened.value) changed = scanFrame() || changed;
    const printChanged = printing.frame();
    const listPrintChanged = listPrinting.frame();
    const navigated = finishNavigation();
    if (!startupPending || diary.status.value !== "ok") {
      return changed || navigated || printChanged || listPrintChanged;
    }
    if (diaryDayOpen()) {
      startupPending = false;
      return changed;
    }
    startupPending = diary.open(today(), false) === "unavailable";
    return changed || !startupPending;
  }

  function openDate() {
    const value = dateInput.value.trim();
    const day = Number(value.slice(0, 4) + value.slice(5, 7) + value.slice(8));
    invalidDate.value = value === "" || dayName(day) !== value;
    if (!invalidDate.value) {
      openDay(day);
    }
  }

  return {
    scanOpened,
    scanScope,
    requestScan,
    closeScanner,
    printing,
    listPrinting,
    printLocale,
    lists,
    diary,
    swipe,
    links: diary.links,
    dateInput,
    invalidDate,
    dayPage,
    calendarOpen,
    calendarMonth,
    openDay,
    toggleCalendar,
    openDate,
    frame,
    service: diary.service,
    serviceFrame: diary.serviceFrame
  };
}

export function JournalView(props: { session: DiarySession; locale: () => number }) {
  const { diary, calendarOpen, calendarMonth, openDay, toggleCalendar } = props.session;
  const locale = props.locale();
  props.session.printLocale.value = locale;
  const state = diary.status.value;
  const selected = diaryDayDate() || today();
  const split = calendarOpen.value && wideJournal();
  return (
    <section
      className="diary-journal"
      onPointerDown={props.session.swipe.begin}
      onPointerUp={props.session.swipe.end}
      onPointerCancel={props.session.swipe.cancel}
    >
      <p role="status" when={state === "guest"}>
        {t(locale, "diary_sign_in")}
      </p>
      <div when={state === "pending" || diary.initialProgress.value !== undefined}>
        <p role="status">
          {t(locale, "diary_loading")}{" "}
          {(diary.initialProgress.value ?? -1) >= 0
            ? `${diary.initialProgress.value}%`
            : ""}
        </p>
        {(diary.initialProgress.value ?? -1) < 0 ? (
          <LinearProgress id="diary-start" label={() => t(locale, "diary_loading")} />
        ) : (
          <LinearProgress
            id="diary-download"
            label={() => t(locale, "diary_loading")}
            value={() => diary.initialProgress.value ?? 0}
            max={100}
          />
        )}
      </div>
      <div className="diary-toolbar" when={state === "failed"}>
        <p role="alert">{t(locale, "diary_load_error")}</p>
        <button className="mui-text" onClick={diary.retry}>
          {t(locale, "diary_retry")}
        </button>
      </div>
      <div className="diary-workspace" when={state === "ok"}>
        <header className="diary-date-heading">
          <button
            id="diary-previous-day"
            className="mui-text diary-icon-button"
            aria-label={t(locale, "back_button")}
            disabled={selected <= 10101}
            onClick={() => openDay(adjacentDay(selected, -1))}
          >
            <DiaryIcon name="previous" />
          </button>
          <h1>{dateTitle(selected, locale)}</h1>
          <button
            id="diary-next-day"
            className="mui-text diary-icon-button"
            aria-label={t(locale, "next_button")}
            disabled={selected >= today()}
            onClick={() => openDay(adjacentDay(selected, 1))}
          >
            <DiaryIcon name="next" />
          </button>
          <ToolbarSettingsButton locale={locale} />
        </header>
        <div className="diary-navigation">
          <div className="diary-date-tools">
            <button
              id="diary-open-today"
              className="mui-button"
              onClick={() => openDay(today())}
            >
              {t(locale, "today_label")}
            </button>
            <button
              id="diary-calendar-toggle"
              className="mui-text diary-icon-button"
              aria-label={t(locale, "focus_calendar")}
              aria-expanded={calendarOpen.value}
              aria-pressed={calendarOpen.value}
              onClick={toggleCalendar}
            >
              <DiaryIcon name="calendar" />
            </button>
          </div>
          {calendarOpen.value && !split ? undefined : (
            <DiaryTools
              locale={props.locale}
              onScan={props.session.requestScan}
              onPrint={props.session.printing.open}
            />
          )}
        </div>
        <p role="alert" when={diary.error.value !== "" && diary.error.value !== "ok"}>
          {t(locale, "diary_load_error")}
        </p>
        <div className={split ? "diary-panes diary-split" : "diary-panes"}>
          {calendarOpen.value ? (
            <DiaryCalendar
              month={calendarMonth.value}
              selected={selected}
              dates={diary.dates.value}
              locale={locale}
              onMonth={(month) => {
                calendarMonth.value = month;
              }}
              onDay={openDay}
              back={t(locale, "back_button")}
              next={t(locale, "next_button")}
            />
          ) : undefined}
          {!calendarOpen.value || split ? (
            <DiaryEditor locale={props.locale} />
          ) : undefined}
        </div>
      </div>
      <ToolbarSettingsPanel locale={locale} />
      <PaperPanel session={props.session.printing} />
      <PaperPanel session={props.session.listPrinting} />
      {props.session.scanOpened.value ? (
        <ScanPanel
          locale={locale}
          scope={props.session.scanScope.value}
          readDay={(day) => diary.scanRead(day, props.session.scanScope.value)}
          saveDay={(day, base, text, ink) =>
            diary.scanSave(day, props.session.scanScope.value, base, text, ink)
          }
          onClose={props.session.closeScanner}
        />
      ) : undefined}
    </section>
  );
}
