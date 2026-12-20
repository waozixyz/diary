import { readData, signal } from "ziran";

export const toolbarFeatures = [
  "undo",
  "redo",
  "spelling",
  "time",
  "gallery"
];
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
      readData("diary", "toolbar-hidden-v1", "")
    )
  )
    .split(",")
    .filter(
      (key, index, keys) => toolbarFeatures.includes(key) && keys.indexOf(key) === index
    )
);
export function toolbarEnabled(key: string): boolean {
  return !toolbarHidden.value.includes(key);
}
