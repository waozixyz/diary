import { viewport } from "ziran";
import { Dialog, DialogBody, DialogActions } from "ziran/ui/dialog";
import { t } from "./locale";
import { HandwritingView } from "./handwriting-view";
import type { DiaryInk } from "./handwriting";
import {
  bindScan,
  capture,
  reviews,
  scannedPages,
  savedEntries,
  scanSaving,
  discardAsked,
  discardTarget,
  requestScanClose,
  takePage,
  allowCamera,
  retryCapture,
  refreshReview,
  editReview,
  chooseReviewMode,
  saveReview,
  nextScanPage,
  scanDate
} from "./scan";
import "./scan.css";

export function ScanPanel(props: {
  locale: number;
  scope: number;
  readDay: (day: number) => string | undefined;
  saveDay: (
    day: number,
    base: string,
    text: string,
    ink?: DiaryInk[]
  ) => string | (() => string);
  onClose: () => void;
}) {
  bindScan(props.scope, props.readDay, props.saveDay);
  const label = (key: string) => t(props.locale, key);
  const state = capture.value;
  const canCapture =
    state.state === "live" ||
    state.state === "ready" ||
    (state.state === "error" && state.preview !== undefined);
  const close = () => {
    if (requestScanClose()) props.onClose();
  };
  return (
    <Dialog
      id="diary-scan-panel"
      open={() => true}
      label={() => label("diary_scan")}
      width={() => Math.min(720, viewport().width - 24)}
      onCancel={close}
      closeLabel={() => label("back_button")}
      scrollable={true}
    >
      <h2>{label("diary_scan")}</h2>
      <DialogBody>
        <p>{label("diary_scan_help")}</p>
        <p role="status">
          {label("diary_scan_pages")}: {scannedPages.value} ·{" "}
          {label("diary_scan_saved")}: {savedEntries.value}
        </p>
        {state.preview && reviews.value.length === 0 ? (
          <img
            className="diary-scan-preview"
            src={state.preview}
            alt={label("diary_scan_preview")}
          />
        ) : undefined}
        {reviews.value.length === 0 ? (
          <div className="diary-scan-capture">
            <p role="status">
              {label(
                state.state === "processing"
                  ? "diary_scan_processing"
                  : state.state === "permission"
                    ? "diary_scan_permission"
                    : state.state === "denied"
                      ? "diary_scan_denied"
                      : state.state === "unavailable"
                        ? "diary_scan_unavailable"
                        : state.state === "error"
                          ? state.reason === "date"
                            ? "diary_scan_date_missing"
                            : "diary_scan_error"
                          : state.state === "ready" && !state.blocks?.length
                            ? "diary_scan_no_blocks"
                            : "diary_scan_position"
              )}
            </p>
            <button
              id="diary-scan-capture"
              className="mui-filled"
              disabled={!canCapture}
              onClick={takePage}
            >
              {label("diary_scan_capture")}
            </button>
            {state.state === "denied" ? (
              <button className="mui-text" onClick={allowCamera}>
                {label("diary_scan_allow")}
              </button>
            ) : undefined}
            {state.state === "error" || state.state === "unavailable" ? (
              <button className="mui-text" onClick={retryCapture}>
                {label("diary_retry")}
              </button>
            ) : undefined}
          </div>
        ) : undefined}
        <div className="diary-scan-reviews">
          {reviews.value.map((entry, index) => (
            <section className="diary-scan-review">
              <h3>
                {label("diary_scan_entry")} {index + 1}
              </h3>
              <label>
                {label("diary_scan_date")}
                <input
                  id={"diary-scan-date-" + index}
                  type="text"
                  value={entry.date}
                  placeholder="YYYY-MM-DD"
                  disabled={entry.saved || scanSaving.value}
                  onInput={(value) => editReview(index, "date", value)}
                />
              </label>
              {scanDate(entry.date) === 0 ? (
                <p role="alert">{label("diary_scan_date_help")}</p>
              ) : undefined}
              <HandwritingView ink={entry.ink} label={label("diary_scan_ink")} />
              <label>
                {label("diary_scan_text")}
                <textarea
                  id={"diary-scan-text-" + index}
                  value={entry.text}
                  disabled={entry.saved || scanSaving.value}
                  onInput={(value) => editReview(index, "text", value)}
                />
              </label>
              {entry.existingText !== "" || entry.existingInk.length > 0 ? (
                <div className="diary-scan-existing">
                  <h4>{label("diary_scan_existing")}</h4>
                  <p>{entry.existingText}</p>
                  <HandwritingView
                    ink={entry.existingInk}
                    label={label("diary_scan_ink")}
                  />
                  <div className="diary-scan-choices">
                    <button
                      className="mui-outlined"
                      aria-pressed={entry.mode === "append"}
                      disabled={entry.saved || scanSaving.value}
                      onClick={() => chooseReviewMode(index, "append")}
                    >
                      {label("diary_scan_append")}
                    </button>
                    <button
                      className="mui-outlined"
                      aria-pressed={entry.mode === "replace"}
                      disabled={entry.saved || scanSaving.value}
                      onClick={() => chooseReviewMode(index, "replace")}
                    >
                      {label("diary_scan_replace")}
                    </button>
                  </div>
                </div>
              ) : undefined}
              <p role="alert" when={entry.error !== ""}>
                {label(entry.error)}
              </p>
              {entry.error === "diary_scan_conflict" ? (
                <button className="mui-outlined" onClick={() => refreshReview(index)}>
                  {label("diary_scan_refresh")}
                </button>
              ) : undefined}
              <button
                id={"diary-scan-save-" + index}
                className="mui-filled"
                disabled={
                  entry.saved ||
                  scanSaving.value ||
                  entry.base === undefined ||
                  entry.day === 0
                }
                onClick={() => saveReview(index)}
              >
                {label(entry.saved ? "diary_scan_entry_saved" : "diary_scan_save")}
              </button>
            </section>
          ))}
        </div>
        {discardAsked.value ? (
          <div role="alert">
            <p>{label("diary_scan_discard_help")}</p>
            <button
              className="mui-outlined"
              onClick={() => {
                if (discardTarget.value === "close") props.onClose();
                else nextScanPage(true);
              }}
            >
              {label("diary_scan_discard")}
            </button>
            <button
              className="mui-text"
              onClick={() => {
                discardAsked.value = false;
              }}
            >
              {label("cancel_button")}
            </button>
          </div>
        ) : undefined}
      </DialogBody>
      <DialogActions>
        <button className="mui-text" disabled={scanSaving.value} onClick={close}>
          {label("back_button")}
        </button>
        {reviews.value.length > 0 ? (
          <button
            id="diary-scan-next"
            className="mui-filled"
            disabled={scanSaving.value}
            onClick={() => nextScanPage()}
          >
            {label("diary_scan_next")}
          </button>
        ) : undefined}
      </DialogActions>
    </Dialog>
  );
}
