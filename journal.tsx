import { signal } from "ziran";
import type { Signal } from "ziran";
import { dateText, today } from "ziran/time/time";
import type { LinkProvider } from "waozi/habits/links";
import { dayName } from "./changes";
import { DiaryEditor } from "./editor";
import { t } from "./locale";
import type { DiaryScope } from "./scope";
import { startDiary } from "./standalone";
import type { DiaryRuntime } from "./standalone";
import { diaryDayOpen } from "./view";

const pageSize = 20;

export interface DiarySession {
  diary: DiaryRuntime;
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
  let shownScope = diary.scopeRevision.value;
  let startupPending = true;

  function frame(): boolean {
    const changed = diary.frame();
    if (diary.scopeRevision.value !== shownScope) {
      shownScope = diary.scopeRevision.value;
      dayPage.value = 0;
      dateInput.value = "";
      invalidDate.value = false;
      startupPending = true;
    }
    if (!startupPending || diary.status.value !== "ok") {
      return changed;
    }
    if (diaryDayOpen()) {
      startupPending = false;
      return changed;
    }
    // A journal restored from its outbox can list days before the replica arrives.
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

export function JournalView(props: {
  session: DiarySession;
  locale: () => number;
  onAccount?: () => void;
}) {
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
    <section className="diary-journal">
      <header className="diary-toolbar" when={props.onAccount !== undefined}>
        <h1>Diary</h1>
        <button
          id="diary-account"
          className="mui-text"
          onClick={() => {
            const openAccount = props.onAccount;
            if (openAccount !== undefined) {
              openAccount();
            }
          }}
        >
          {t(locale, "diary_account")}
        </button>
      </header>
      <p role="status" when={state === "guest"}>
        {t(locale, "diary_sign_in")}
      </p>
      <p role="status" when={state === "pending"}>
        {t(locale, "diary_loading")}
      </p>
      <div className="diary-toolbar" when={state === "failed" || diary.syncError.value}>
        <p role="alert">
          {t(locale, diary.syncError.value ? "diary_sync_error" : "diary_load_error")}
        </p>
        <button className="mui-text" when={diary.syncError.value} onClick={diary.retry}>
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
