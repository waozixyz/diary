import { readData, writeData, signal, viewport } from "ziran";
import { Dialog, DialogBody, DialogActions } from "ziran/ui/dialog";
import { DiaryIcon } from "./icon";
import { t } from "./locale";
import "./toolbar.css";

export const toolbarFeatures = [
  "undo",
  "redo",
  "spelling",
  "time",
  "print",
  "camera",
  "lists",
  "gallery"
];
const labelKeys: Record<string, string> = {
  undo: "diary_undo",
  redo: "diary_redo",
  spelling: "diary_check_spelling",
  time: "diary_insert_time",
  print: "diary_print",
  camera: "diary_scan",
  lists: "diary_lists",
  gallery: "diary_gallery"
};
export function normalizeToolbar(value: string): string[] {
  const result: string[] = [];
  for (const key of value.split(",")) {
    if (toolbarFeatures.includes(key) && !result.includes(key)) result.push(key);
  }
  for (const key of toolbarFeatures) if (!result.includes(key)) result.push(key);
  return result;
}
export const toolbarOrder = signal(
  normalizeToolbar(readData("diary", "toolbar-order-v1", toolbarFeatures.join(",")))
);
export const toolbarHidden = signal(
  readData("diary", "toolbar-hidden-v1", "").split(",")
);
export const toolbarSettings = signal(false);
export function featureLabel(locale: number, key: string): string {
  return t(locale, labelKeys[key]);
}
export function toolbarEnabled(key: string): boolean {
  return !toolbarHidden.value.includes(key);
}
function toggle(key: string) {
  toolbarHidden.value = toolbarEnabled(key)
    ? toolbarHidden.value.concat([key])
    : toolbarHidden.value.filter((item) => item !== key);
  writeData("diary", "toolbar-hidden-v1", toolbarHidden.value.join(","));
}
function move(key: string, offset: number) {
  const order = toolbarOrder.value.slice();
  const index = order.indexOf(key),
    target = index + offset;
  if (index < 0 || target < 0 || target >= order.length) return;
  const other = order[target];
  order[target] = key;
  order[index] = other;
  toolbarOrder.value = order;
  writeData("diary", "toolbar-order-v1", order.join(","));
}
let drag: { key: string; y: number } | undefined;
export function ToolbarSettingsButton(props: { locale: number }) {
  return (
    <button
      id="diary-settings"
      className="mui-text diary-icon-button"
      aria-label={t(props.locale, "diary_toolbar_settings")}
      onClick={() => {
        toolbarSettings.value = true;
      }}
    >
      <DiaryIcon name="settings" />
    </button>
  );
}
export function ToolbarSettingsPanel(props: { locale: number }) {
  const locale = props.locale;
  return toolbarSettings.value ? (
    <Dialog
      id="diary-toolbar-settings"
      open={() => toolbarSettings.value}
      label={() => t(locale, "diary_toolbar_settings")}
      width={() => Math.min(440, viewport().width - 24)}
      onCancel={() => {
        toolbarSettings.value = false;
        drag = undefined;
      }}
      closeLabel={() => t(locale, "back_button")}
      scrollable={true}
    >
      <h2>{t(locale, "diary_toolbar_settings")}</h2>
      <DialogBody>
        <p>{t(locale, "diary_toolbar_help")}</p>
        <div className="diary-feature-list">
          {toolbarOrder.value.map((key, index) => (
            <div className="diary-feature-row">
              <button
                className="mui-text diary-drag"
                aria-label={t(locale, "diary_move") + ": " + featureLabel(locale, key)}
                onPointerDown={(event) => {
                  drag = { key, y: event.clientY };
                }}
                onPointerUp={(event) => {
                  const start = drag;
                  drag = undefined;
                  if (
                    start &&
                    start.key === key &&
                    Math.abs(event.clientY - start.y) >= 24
                  )
                    move(key, event.clientY > start.y ? 1 : -1);
                }}
                onPointerCancel={() => {
                  drag = undefined;
                }}
              >
                ≡
              </button>
              <button
                className="mui-text diary-feature-toggle"
                aria-pressed={toolbarEnabled(key)}
                onClick={() => toggle(key)}
              >
                {toolbarEnabled(key) ? "✓ " : "○ "}
                {featureLabel(locale, key)}
              </button>
              <button
                className="mui-text"
                disabled={index === 0}
                aria-label={
                  t(locale, "diary_move_up") + ": " + featureLabel(locale, key)
                }
                onClick={() => move(key, -1)}
              >
                ↑
              </button>
              <button
                className="mui-text"
                disabled={index === toolbarOrder.value.length - 1}
                aria-label={
                  t(locale, "diary_move_down") + ": " + featureLabel(locale, key)
                }
                onClick={() => move(key, 1)}
              >
                ↓
              </button>
            </div>
          ))}
        </div>
      </DialogBody>
      <DialogActions>
        <button
          className="mui-text"
          onClick={() => {
            toolbarOrder.value = toolbarFeatures.slice();
            toolbarHidden.value = [];
            writeData("diary", "toolbar-order-v1", toolbarFeatures.join(","));
            writeData("diary", "toolbar-hidden-v1", "");
          }}
        >
          {t(locale, "diary_toolbar_reset")}
        </button>
        <button
          className="mui-filled"
          onClick={() => {
            toolbarSettings.value = false;
            drag = undefined;
          }}
        >
          {t(locale, "diary_spelling_ok")}
        </button>
      </DialogActions>
    </Dialog>
  ) : null;
}
