import { signal } from "ziran";
import { LinearProgress } from "ziran/mui/linear-progress";
import { calendarDate, dayOrdinal } from "ziran/time/calendar";
import type { PointerEvent, Signal } from "ziran";
import { dateText, today } from "ziran/time/time";
import type { LinkProvider } from "waozi/habits/links";
import { dayName } from "./changes";
import { DiaryEditor } from "./editor";
import { t } from "./locale";
import type { DiaryScope } from "./scope";
import { startDiary } from "./standalone";
import type { DiaryRuntime } from "./standalone";
import { diaryDayDate, diaryDayOpen, diaryDaySaved, saveDiaryDay } from "./view";

const pageSize = 20;

export interface DiarySession {
  diary: DiaryRuntime;
  swipe: { begin: (event: PointerEvent) => void; end: (event: PointerEvent) => boolean; cancel: () => void };
  links: LinkProvider;
  dateInput: Signal<string>;
  invalidDate: Signal<boolean>;
  dayPage: Signal<number>;
  openDate: () => void;
  frame: () => boolean;
  service: (request: string) => string;
  serviceFrame: () => boolean;
}

export function createJournalSession(
  onOpen: () => void,
  selectedScope: (() => DiaryScope | undefined) | undefined
): DiarySession {
  const diary = startDiary(onOpen, selectedScope);
  const dateInput = signal("");
  const invalidDate = signal(false);
  const dayPage = signal(0);
  let requestedDay = 0;

  function finishNavigation(): boolean {
    if (requestedDay === 0 || !diaryDaySaved()) {
      return false;
    }
    if (diary.open(requestedDay) !== "ok") {
      requestedDay = 0;
      return true;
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
      touch = diary.status.value !== "ok" ? undefined : {
        x: event.clientX, y: event.clientY, day: diaryDayDate() || today(), scope: diary.scopeRevision.value
      };
    },
    cancel() { touch = undefined; },
    end(event: PointerEvent): boolean {
      const start = touch;
      touch = undefined;
      if (!start || start.scope !== diary.scopeRevision.value || start.day !== (diaryDayDate() || today())) return false;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (Math.abs(dx) < 36 || Math.abs(dx) < 1.5 * Math.abs(dy)) return false;
      openDay(calendarDate(dayOrdinal(start.day) + (dx < 0 ? 1 : -1)));
      return true;
    }
  };

  let shownScope = diary.scopeRevision.value;
  let startupPending = true;

  function frame(): boolean {
    const changed = diary.frame();
    if (diary.scopeRevision.value !== shownScope) {
      shownScope = diary.scopeRevision.value;
      dayPage.value = 0;
      dateInput.value = "";
      invalidDate.value = false;
      requestedDay = 0;
      startupPending = true;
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
      diary.open(day);
    }
  }

  return {
    diary,
    swipe,
    links: diary.links,
    dateInput,
    invalidDate,
    dayPage,
    openDate,
    frame,
    service: diary.service,
    serviceFrame: diary.serviceFrame
  };
}

export function JournalView(props: { session: DiarySession; locale: () => number }) {
  const { diary, dateInput, invalidDate, dayPage, openDate } = props.session;
  const locale = props.locale();
  const state = diary.status.value;
  const dates = diary.dates.value;
  const last = Math.max(0, Math.ceil(dates.length / pageSize) - 1);
  const page = Math.min(last, dayPage.value);
  const visible: number[] = [];
  for (
    let i = page * pageSize;
    i < Math.min(dates.length, (page + 1) * pageSize);
    i++
  ) {
    visible.push(dates[i]);
  }
  return (
    <section className="diary-journal" onPointerDown={props.session.swipe.begin}
      onPointerUp={props.session.swipe.end} onPointerCancel={props.session.swipe.cancel}>
      <p role="status" when={state === "guest"}>
        {t(locale, "diary_sign_in")}
      </p>
      <div when={state === "pending" || diary.initialProgress.value !== undefined}>
        <p role="status">{t(locale, "diary_loading")} {(diary.initialProgress.value ?? -1) >= 0 ? `${diary.initialProgress.value}%` : ""}</p>
        {(diary.initialProgress.value ?? -1) < 0 ? (
          <LinearProgress id="diary-start" label={() => t(locale, "diary_loading")} />
        ) : (
          <LinearProgress id="diary-download" label={() => t(locale, "diary_loading")} value={() => diary.initialProgress.value ?? 0} max={100} />
        )}
      </div>
      <div className="diary-toolbar" when={state === "failed"}>
        <p role="alert">{t(locale, "diary_load_error")}</p>
        <button className="mui-text" onClick={diary.retry}>
          {t(locale, "diary_retry")}
        </button>
      </div>
      <div when={state === "ok"}>
        <div className="diary-toolbar">
          <button
            id="diary-open-today"
            className="mui-filled"
            onClick={() => {
              invalidDate.value = false;
              diary.open(today());
            }}
          >
            {t(locale, "today_label")}
          </button>
          <input
            id="diary-date"
            className="diary-date"
            type="text"
            dir="ltr"
            aria-label={t(locale, "diary_open_date")}
            placeholder="YYYY-MM-DD"
            maxLength={10}
            value={dateInput.value}
            onInput={(value) => {
              dateInput.value = value;
              invalidDate.value = false;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                openDate();
                return true;
              }
            }}
          />
          <button id="diary-open-date" className="mui-text" onClick={openDate}>
            {t(locale, "diary_open_date")}
          </button>
        </div>
        <p
          role="alert"
          when={
            invalidDate.value ||
            (diary.error.value !== "" && diary.error.value !== "ok")
          }
        >
          {t(locale, invalidDate.value ? "diary_invalid_date" : "diary_load_error")}
        </p>
        <DiaryEditor locale={props.locale} />
        <p id="diary-empty" role="status" when={dates.length === 0 && !diaryDayOpen()}>
          {t(locale, "diary_empty")}
        </p>
        <ul className="diary-days" when={dates.length > 0}>
          {visible.map((date) => (
            <li key={String(date)}>
              <button
                id={"diary-day-" + date}
                className="mui-text"
                onClick={() => {
                  invalidDate.value = false;
                  diary.open(date);
                }}
              >
                {dateText(date)}
              </button>
            </li>
          ))}
        </ul>
        <div className="diary-toolbar" when={last > 0}>
          <button
            className="mui-text"
            disabled={page === 0}
            onClick={() => {
              dayPage.value = page - 1;
            }}
          >
            {t(locale, "back_button")}
          </button>
          <button
            className="mui-text"
            disabled={page === last}
            onClick={() => {
              dayPage.value = page + 1;
            }}
          >
            {t(locale, "next_button")}
          </button>
        </div>
      </div>
    </section>
  );
}
