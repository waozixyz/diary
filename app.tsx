import { readData, signal, type Element } from "ziran";
import { ToolbarSettingsButton, ToolbarSettingsPanel } from "./toolbar";
import { languageCodes, languageDirections } from "ziran/i18n/languages";
import { profileTheme } from "waozi/entity/profile";
import {
  cancelAccount,
  ProfilePicture,
  ProfileScreen,
  profilePicture,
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
import { createJournalSession, JournalView } from "./journal";
import { t } from "./locale";
import "./standalone.css";

const accountPage = signal<Element | undefined>(undefined);
const diary = createJournalSession(closeProfile, undefined);
const language = signal(0),
  style = signal("visibility:hidden"),
  themeClass = signal("mui");
let frameUi: ((time: number) => boolean) | undefined;

function startUi() {
  const appearance = profileTheme();
  const frameAccounts = startStandaloneAccounts(
    undefined,
    undefined,
    undefined,
    "diary"
  );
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
  return uiChanged || diaryChanged;
}

function closeProfile() {
  accountPage.value = undefined;
}

function openProfile() {
  // Keep the same dialog state across journal and account refreshes for this visit.
  accountPage.value = (
    <ProfileScreen
      active={() => accountPage.value !== undefined}
      locale={() => language.value}
      onBack={closeProfile}
      unlocked={() => false}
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
            <ToolbarSettingsButton locale={locale} />
            <button
              id="diary-account"
              aria-label={t(locale, "diary_account")}
              title={t(locale, "diary_account")}
              onClick={openProfile}
            >
              <ProfilePicture
                choice={() => profilePicture("entity")}
                size={40}
                label={() => t(language.value, "diary_account")}
                avatar={true}
              />
            </button>
          </header>
          <JournalView session={diary} locale={() => language.value} />
          <ToolbarSettingsPanel locale={locale} />
        </div>
      )}
    </main>
  );
}

export default (
  <window title="Diary" w={760} h={780}>
    <Diary />
  </window>
);
