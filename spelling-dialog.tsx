import { viewport } from "ziran";
import { Dialog, DialogActions, DialogBody } from "ziran/ui/dialog";
import { t } from "./locale";
import {
  agreeSpelling,
  cancelSpelling,
  spellingBusy,
  spellingDialog,
  spellingStatus
} from "./spelling";
import "./spelling.css";

export function SpellingPanel(props: { locale: number }) {
  const label = (key: string) => t(props.locale, key);
  return (
    <div className="diary-spelling">
      {spellingDialog.value ? (
        <Dialog
          id="diary-spelling-consent"
          open={() => spellingDialog.value}
          label={() => label("diary_spelling_title")}
          width={() => Math.min(392, viewport().width - 32)}
          onCancel={cancelSpelling}
          closeLabel={() => label("cancel_button")}
          scrollable={true}
        >
          <h2>{label("diary_spelling_title")}</h2>
          <DialogBody>
            <p>{label("diary_spelling_send")}</p>
            <p>{label("diary_spelling_usage")}</p>
          </DialogBody>
          <DialogActions>
            <button
              id="diary-spelling-decline"
              className="mui-outlined"
              onClick={cancelSpelling}
            >
              {label("diary_spelling_decline")}
            </button>
            <button
              id="diary-spelling-agree"
              className="mui-filled"
              onClick={agreeSpelling}
            >
              {label("diary_spelling_agree")}
            </button>
          </DialogActions>
        </Dialog>
      ) : undefined}
      {spellingBusy.value || spellingStatus.value !== "" ? (
        <div className="diary-spelling-notice">
          <p role="status">
            {label(spellingBusy.value ? "diary_spelling_wait" : spellingStatus.value)}
          </p>
          <button
            className="mui-text"
            id="diary-spelling-dismiss"
            onClick={cancelSpelling}
          >
            {label(spellingBusy.value ? "cancel_button" : "diary_spelling_ok")}
          </button>
        </div>
      ) : undefined}
    </div>
  );
}
