import { DiaryIcon } from "./icon";
import { signal, viewport } from "ziran";
import type { PointerEvent, Signal } from "ziran";
import { Snackbar } from "ziran/mui/snackbar";
import { today } from "ziran/time/time";
import type { LinkProvider } from "ziran/app/links";
import { dayName } from "./changes";
import { adjacentDay, dateTitle, DiaryCalendar, firstOfMonth } from "./calendar";
import { DiaryEditor, DiaryNotices, DiaryTools } from "./editor";
import { t } from "./locale";
import type { DiaryScope } from "./scope";
import { startDiary } from "./standalone";
import type { DiaryRuntime } from "./standalone";
import {
  diaryDayDate,
  diaryDayOpen,
  diaryDaySaved,
  keepDiaryDraft,
  saveDiaryDay
} from "./view";

function wideJournal(): boolean {
  return viewport().width >= 900;
}

export interface DiarySession {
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
  /** When frame() has work again, in Date.now() milliseconds. */
  due: () => number;
  /** Hands the newest text to the storage. Call it before the window closes. */
  keepDraft: () => void;
  service: (request: string) => string;
  serviceFrame: () => boolean;
}

export function createJournalSession(
  onOpen: () => void,
  selectedScope: (() => DiaryScope | undefined) | undefined,
  syncEnabled?: () => boolean
): DiarySession {
  const diary = startDiary(onOpen, selectedScope, syncEnabled);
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
    if (!wideJournal()) {
      calendarOpen.value = false;
    }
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
      ) {
        return false;
      }
      const dx = event.clientX - start.x,
        dy = event.clientY - start.y;
      if (Math.abs(dx) < 36 || Math.abs(dx) < 1.5 * Math.abs(dy)) {
        return false;
      }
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
    }
    const navigated = finishNavigation();
    if (!startupPending || diary.status.value !== "ok") {
      return changed || navigated;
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

  // Select the device's journal and open today before the first view is built.
  // Subsequent frames retry asynchronous storage and keep account sync moving.
  frame();
  return {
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
    due: () => (startupPending || requestedDay !== 0 ? 0 : diary.due()),
    keepDraft: keepDiaryDraft,
    service: diary.service,
    serviceFrame: diary.serviceFrame
  };
}

export function JournalView(props: { session: DiarySession; locale: () => number }) {
  const { diary, calendarOpen, calendarMonth, openDay, toggleCalendar } = props.session;
  const locale = props.locale();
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
      <Snackbar
        id="diary-sign-in-notice"
        open={() => diary.status.value === "guest"}
        message={() => t(props.locale(), "diary_sign_in")}
        closeLabel={() => t(props.locale(), "close_button")}
        autoHideDuration={0}
      />
      <Snackbar
        id="diary-load-notice"
        open={() => diary.status.value === "failed"}
        message={() => t(props.locale(), "diary_load_error")}
        closeLabel={() => t(props.locale(), "close_button")}
        autoHideDuration={0}
      />
      <Snackbar
        id="diary-open-notice"
        open={() => diary.error.value !== "" && diary.error.value !== "ok"}
        message={() => t(props.locale(), "diary_load_error")}
        closeLabel={() => t(props.locale(), "close_button")}
        autoHideDuration={6000}
        onClose={() => {
          diary.error.value = "";
        }}
      />
      <DiaryNotices locale={props.locale} />
      <div className="diary-toolbar" when={state === "failed"}>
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
            <DiaryTools locale={props.locale} />
          )}
        </div>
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
    </section>
  );
}
