// Run through private-app. Use the browser photo store against isolated documents.
import { print } from "ziran";
import { encodeHex } from "ziran/bytes/hex";
import { digestSha256 } from "ziran/crypto/sha256";
import { workspace } from "ziran/files/workspace";
import { browserPhotos } from "../browser-photos";
import { saveChosenPhotos } from "../adding";

function check(value: boolean, message: string) {
  if (!value) throw new Error(message);
}

export function main() {
  const files = workspace("picked-check");
  const store = browserPhotos("picked-check");
  function image(size: number) {
    const data: number[] = [];
    for (let i = 0; i < size; i++) data.push((13 * i + 17) % 256);
    const file = encodeHex(digestSha256(data) ?? []) + ".jpg";
    const writer = files.create(file, size);
    for (let i = 0; i < size; i += 65536) writer.write(data.slice(i, i + 65536));
    writer.finish();
    return { file, bytes: size, width: 50, height: 50 };
  }
  const item = { photo: image(300001), preview: image(4096) };
  let records = 0;
  const record = () => {
    records++;
    return { result: "ok", embeds: [item.photo.file] };
  };
  const chosen = saveChosenPhotos([item], (name, size) => store.save(files, name, size), () => true, record);
  const tick = chosen.result as () => string;
  let state = "pending";
  for (let i = 0; i < 10000 && state === "pending"; i++) {
    check(!chosen.embeds.length && records === 0, "photo visible before durable save");
    state = tick();
  }
  check(state === "ok" && chosen.embeds.length === 1 && records === 1, "photo not recorded once");
  for (const part of [item.photo, item.preview]) {
    files.remove(part.file);
    check(browserPhotos("picked-check").restore(files, part.file, part.bytes), "restore and verify photo bytes");
  }
  const refused = saveChosenPhotos([item], (name) => () => name === item.preview.file ? "failed" : "done", () => true, record);
  const fail = refused.result as () => string;
  check(fail() === "pending" && fail() === "failed" && !refused.embeds.length, "failed preview");
  let current = true;
  const switched = saveChosenPhotos([item], () => () => "done", () => current, record);
  const step = switched.result as () => string;
  check(step() === "pending" && step() === "pending", "both parts written");
  current = false;
  check(step() === "unavailable" && records === 1 && !switched.embeds.length, "account changed before record");
  check(saveChosenPhotos([item], undefined, () => true, record).result === "ok" && records === 2, "native path");
  files.close();
  print("PASS picked photos, preview, reopen, failed save and account change");
}
