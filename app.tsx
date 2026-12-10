import { readData, signal } from "ziran";
import { languageCodes, languageDirections } from "ziran/i18n/languages";
import { systemTheme } from "ziran/mui/system";
import { dateText, today } from "ziran/time/time";
import {
  ProfileScreen,
  profileLanguage,
  startStandaloneAccounts
} from "waozi/entity/profile";
import "ziran/mui/palette.css";
import "ziran/mui/foundation.css";
import "ziran/mui/typography.css";
import "ziran/mui/controls.css";
import "ziran/mui/selection.css";
import "ziran/mui/surfaces.css";
import "ziran/mui/navigation.css";
import "ziran/mui/layout.css";
import "ziran/mui/progress.css";
import "ziran/mui/accordion.css";
import "ziran/mui/platform.css";
import { dayName } from "./changes";
import { t } from "./locale";
import { DiaryEditor } from "./editor";
import { startDiary } from "./standalone";

const accountPage = signal(false);
const diary = startDiary(() => {
  accountPage.value = false;
});
const dateInput = signal("");
const invalidDate = signal(false);
const dayPage = signal(0);
const pageSize = 20;
const language = signal(0),
  style = signal("visibility:hidden"),
  themeClass = signal("mui");
let frameUi: ((time: number) => boolean) | undefined;
let shownScope = diary.scopeRevision.value;

function startUi() {
  const appearance = systemTheme();
  const frameAccounts = startStandaloneAccounts();
  const storedLocale = readData<number>("entity", "language", 0);
  const deviceLocale = languageCodes[storedLocale] === undefined ? 0 : storedLocale;
  language.value = deviceLocale;
  style.value = appearance.style();
  themeClass.value = appearance.className();
  return (time: number) => {
    const themeChanged = appearance.frame(time);
    if (themeChanged) {
      style.value = appearance.style();
      themeClass.value = appearance.className();
    }
    const accountChanged = frameAccounts();
    const code = profileLanguage();
    let locale = deviceLocale;
    for (let i = 0; i < languageCodes.length; i++) {
      if (languageCodes[i] === code) {
        locale = i;
        break;
      }
    }
    const languageChanged = language.value !== locale;
    language.value = locale;
    return themeChanged || accountChanged || languageChanged;
  };
}

export function DiaryService(request: string): string {
  return diary.service(request);
}

export function DiaryServiceFrame(): boolean {
  return diary.serviceFrame();
}

function frame(time: number): boolean {
  const ui = frameUi;
  let uiChanged = true;
  if (ui === undefined) {
    frameUi = startUi();
  } else {
    uiChanged = ui(time);
  }
  const diaryChanged = diary.frame();
  if (diary.scopeRevision.value !== shownScope) {
    shownScope = diary.scopeRevision.value;
    dayPage.value = 0;
    dateInput.value = "";
    invalidDate.value = false;
  }
  return uiChanged || diaryChanged;
}

function openDate() {
  const value = dateInput.value.trim();
  const day = Number(value.slice(0, 4) + value.slice(5, 7) + value.slice(8));
  invalidDate.value = value === "" || dayName(day) !== value;
  if (!invalidDate.value) {
    diary.open(day);
  }
}

function Journal() {
  const locale = language.value;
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
      <header className="diary-toolbar">
        <h1>Diary</h1>
        <button
          id="diary-account"
          className="mui-text"
          onClick={() => {
            accountPage.value = true;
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
        <p id="diary-empty" role="status" when={dates.length === 0}>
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

function Diary() {
  const locale = language.value;
  return (
    <main
      className={themeClass.value + " diary"}
      style={style.value}
      lang={languageCodes[locale]}
      dir={languageDirections[locale]}
      onFrame={frame}
    >
      {accountPage.value ? (
        <ProfileScreen
          active={() => accountPage.value}
          locale={() => language.value}
          onBack={() => {
            accountPage.value = false;
          }}
          unlocked={() => false}
        />
      ) : (
        <Journal />
      )}
      <DiaryEditor locale={() => language.value} />
    </main>
  );
}

export default (
  <window title="Diary" w={760} h={780}>
    <Diary />
  </window>
);
