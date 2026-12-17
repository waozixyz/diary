import { bounds, readData, writeData, signal, viewport } from "ziran";
import type { KeyEvent } from "ziran";
import { dragGesture } from "ziran/ui/drag";
import { Settings2 } from "ziran/icons/lucide-react";
import { Dialog, DialogBody, DialogActions } from "ziran/ui/dialog";
import { DiaryIcon, type DiaryIconName } from "./icon";
import { t } from "./locale";
import "./toolbar.css";

export const toolbarFeatures = [
  "undo",
  "redo",
  "spelling",
  "time",
  "print",
  "camera",
  "gallery"
];
const labelKeys: Record<string, string> = {
  undo: "diary_undo",
  redo: "diary_redo",
  spelling: "diary_check_spelling",
  time: "diary_insert_time",
  print: "diary_print",
  camera: "diary_scan",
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
  readData(
    "diary",
    "toolbar-hidden-v3",
    readData(
      "diary",
      "toolbar-hidden-v2",
      "camera," + readData("diary", "toolbar-hidden-v1", "")
    ) + ",print"
  )
    .split(",")
    .filter(
      (key, index, keys) => toolbarFeatures.includes(key) && keys.indexOf(key) === index
    )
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
  writeData("diary", "toolbar-hidden-v3", toolbarHidden.value.join(","));
}
function place(key: string, target: number) {
  const order = toolbarOrder.value.filter((item) => item !== key);
  if (target < 0 || target > order.length) return false;
  order.splice(target, 0, key);
  if (order.join(",") === toolbarOrder.value.join(",")) return false;
  toolbarOrder.value = order;
  return true;
}
function save() {
  writeData("diary", "toolbar-order-v1", toolbarOrder.value.join(","));
}
function slot(y: number): number {
  const order = toolbarOrder.value;
  for (let index = 0; index < order.length; index++) {
    const row = bounds("diary-feature-" + order[index]);
    if (row !== undefined && y < row.y + row.height / 2) return index;
  }
  return order.length - 1;
}
const drag = dragGesture({
  handle: true,
  tap: () => {},
  move: (key, point) => {
    place(key, slot(point.y));
  },
  drop: (key, point) => {
    place(key, slot(point.y));
    save();
  }
});
function nudge(key: string, event: KeyEvent): boolean {
  const offset = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
  if (offset === 0) return false;
  if (place(key, toolbarOrder.value.indexOf(key) + offset)) save();
  return true;
}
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
      <Settings2 />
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
        drag.cancel();
      }}
      closeLabel={() => t(locale, "back_button")}
      scrollable={true}
    >
      <h2>{t(locale, "diary_toolbar_settings")}</h2>
      <DialogBody>
        <div className="diary-feature-list" onFrame={drag.frame}>
          {toolbarOrder.value.map((key) => (
            <div
              id={"diary-feature-" + key}
              className={
                "diary-feature-row" +
                (drag.moving.value && drag.active.value === key ? " diary-feature-moving" : "")
              }
            >
              <button
                className="mui-text diary-drag"
                aria-label={t(locale, "diary_move") + ": " + featureLabel(locale, key)}
                onPointerDown={(event) => drag.start(key, event)}
                onPointerMove={drag.move}
                onPointerUp={drag.release}
                onPointerCancel={() => drag.cancel()}
                onClick={(event) => drag.click(key, event)}
                onKeyDown={(event) => nudge(key, event)}
              >
                <DiaryIcon name="drag" />
              </button>
              <button
                className="mui-text diary-feature-toggle"
                aria-label={featureLabel(locale, key)}
                aria-pressed={toolbarEnabled(key)}
                onClick={() => toggle(key)}
              >
                <DiaryIcon name={key as DiaryIconName} />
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
            toolbarHidden.value = ["camera", "print"];
            writeData("diary", "toolbar-order-v1", toolbarFeatures.join(","));
            writeData("diary", "toolbar-hidden-v3", "camera,print");
          }}
        >
          {t(locale, "diary_toolbar_reset")}
        </button>
        <button
          className="mui-filled"
          onClick={() => {
            toolbarSettings.value = false;
            drag.cancel();
          }}
        >
          {t(locale, "diary_spelling_ok")}
        </button>
      </DialogActions>
    </Dialog>
  ) : null;
}
