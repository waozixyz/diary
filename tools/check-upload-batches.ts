import { print } from "ziran";
import { documents } from "ziran/storage/documents";
import { diaryAccount } from "../account";

export function main() {
  const storage = documents("diary-batch-check");
  while (!storage.ready()) if (storage.failed()) throw new Error("storage");
  const journal = diaryAccount(storage,
    { owner: "a".repeat(64), node: "https://fixture.invalid" }, "ab".repeat(2560));
  journal.read();
  for (let i = 1; i <= 22; i++) {
    const result = journal.save(20251200 + i, "", "Day " + i);
    let state: string = "pending";
    const end = Date.now() + 10000;
    while (state === "pending" && Date.now() < end) {
      state = typeof result === "string" ? (result as string) : (result as () => string)();
    }
    if (state !== "ok") throw new Error("save " + state);
  }
  const store = journal.store;
  function finish(limit: number, expected: number, version: number) {
    const exchange = store.startSync(true, limit).exchange;
    if (!exchange || exchange.request().writes.length !== expected) throw new Error("selection");
    if (exchange.stage("", { version, cursor: "", records: exchange.request().writes }) !== "ok") throw new Error("stage");
    const end = Date.now() + 10000;
    let status = exchange.finish();
    while (status === "pending" && Date.now() < end) status = exchange.finish();
    if (status !== "ok") throw new Error("finish " + status);
  }
  finish(200, 0, 1);
  const full = store.startSync().exchange?.request().writes ?? [];
  if (full.length < 22) throw new Error("expected all days");
  finish(5, 5, 6);
  const next = store.startSync().exchange?.request().writes ?? [];
  if (next.length !== full.length - 5 || next[0].sequence !== full[5].sequence) {
    throw new Error("unsent days must remain pending");
  }
  print("PASS Diary reduced batch preserves unsent days");
}
