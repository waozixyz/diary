import { readData, signal, type Element } from "ziran";
import { languageCodes, languageDirections } from "ziran/i18n/languages";
import { profileTheme } from "waozi/entity/profile";
import {
  cancelAccount,
  ProfilePicture,
  ProfileScreen,
  profilePicture,
  profileLanguage,
  standaloneAccountsDue,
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
import { DiaryIcon } from "./icon";
import { createJournalSession, JournalView } from "./journal";
import { t } from "./locale";
import { SpellingSetting } from "./spelling-dialog";
import "./standalone.css";

const accountPage = signal<Element | undefined>(undefined);
const diary = createJournalSession(closeProfile, undefined);
const language = signal(0),
  style = signal(""),
  themeClass = signal("mui");
let frameAccounts: (() => boolean) | undefined;
let journalShown = false;

function startUi() {
  const appearance = profileTheme();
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
    const accountChanged = frameAccounts?.() ?? false;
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

const frameUi = startUi();

export function DiaryService(request: string): string {
  return diary.service(request);
}

export function DiaryServiceFrame(): boolean {
  return diary.serviceFrame();
}

function startAccounts() {
  if (frameAccounts === undefined) {
    frameAccounts = startStandaloneAccounts(undefined, undefined, undefined, "diary");
  }
}

const longestSleep = 3600000;

function frame(time: number): boolean | { nextFrame: number } {
  // Show the local journal first. Account access follows in the background.
  if (journalShown) {
    startAccounts();
  }
  journalShown = true;
  const uiChanged = frameUi(time);
  const diaryChanged = diary.frame();
  if (uiChanged || diaryChanged || frameAccounts === undefined) {
    return uiChanged || diaryChanged;
  }
  const wait = Math.min(standaloneAccountsDue(), diary.due()) - Date.now();
  const next = Math.min(time + wait, profileTheme().due?.() ?? time, time + longestSleep);
  return next > time ? { nextFrame: next } : false;
}

function closeProfile() {
  accountPage.value = undefined;
}

function openProfile() {
  startAccounts();
  // Keep the same dialog state across journal and account refreshes for this visit.
  accountPage.value = (
    <ProfileScreen
      active={() => accountPage.value !== undefined}
      locale={() => language.value}
      onBack={closeProfile}
      unlocked={() => false}
      actions={<SpellingSetting locale={() => language.value} />}
    />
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
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !accountPage.value) {
          return false;
        }
        cancelAccount();
        closeProfile();
        return true;
      }}
    >
      {accountPage.value ?? (
        <div className="diary-standalone">
          <header className="diary-profile-bar">
            <h1>Diary</h1>
            <button
              id="diary-account"
              aria-label={t(locale, "diary_account")}
              title={t(locale, "diary_account")}
              onClick={openProfile}
            >
              {profilePicture("entity") === undefined ? (
                <DiaryIcon name="account" />
              ) : (
                <ProfilePicture
                  choice={() => profilePicture("entity")}
                  size={40}
                  label={() => t(language.value, "diary_account")}
                  avatar={true}
                />
              )}
            </button>
          </header>
          <JournalView session={diary} locale={() => language.value} />
        </div>
      )}
    </main>
  );
}

/** Text typed since the last draft would otherwise go with the window. */
function closeWindow(): boolean {
  diary.keepDraft();
  return true;
}

export default (
  <window title="Diary" w={760} h={780} onCloseRequest={closeWindow}>
    <Diary />
  </window>
);
