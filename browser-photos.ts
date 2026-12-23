import { encodeHex } from "ziran/bytes/hex";
import { createSha256 } from "ziran/crypto/sha256";
import type { Workspace } from "ziran/files/workspace";
import { documents, type DocumentWrite } from "ziran/storage/documents";

// The web workspace lasts for the page. Store each verified original and its
// preview in the journal's IndexedDB namespace before publishing their rows.
const block = 65536;
export function browserPhotos(namespace: string) {
  const store = documents(namespace);
  const part = (name: string, offset: number) => name + "." + offset;
  function restore(files: Workspace, name: string, size: number): boolean {
    if (!store.ready() || !name.endsWith(".jpg") || size <= 0 || size > 67108864)
      return false;
    const first = store.readBytes(part(name, 0));
    if (!first.ok || first.missing) return false;
    const writer = files.create(name, size);
    const digest = createSha256();
    let complete = false;
    try {
      for (let offset = 0; offset < size; offset += block) {
        const row = offset === 0 ? first : store.readBytes(part(name, offset));
        const bytes = row.bytes;
        if (
          !row.ok ||
          row.missing ||
          !bytes ||
          bytes.length !== Math.min(block, size - offset)
        )
          return false;
        digest.update(bytes);
        writer.write(bytes);
      }
      if (encodeHex(digest.finish()) !== name.slice(0, 64)) return false;
      writer.finish();
      complete = true;
      return true;
    } finally {
      if (!complete) writer.abort();
      digest.close();
    }
  }
  function save(files: Workspace, name: string, size: number) {
    let offset = 0;
    let pending: DocumentWrite[] = [];
    return (): "working" | "done" | "failed" => {
      if (store.failed() || pending.some((write) => write.failed() || write.conflict()))
        return "failed";
      if (!store.ready() || pending.some((write) => !write.done())) return "working";
      if (offset === size) return "done";
      pending = [];
      const reader = files.open(name, size);
      try {
        while (offset < size && pending.length < 4) {
          const length = Math.min(block, size - offset);
          const bytes = reader.read(offset, length);
          if (bytes.length !== length) return "failed";
          const write = store.writeBytes(part(name, offset), bytes);
          if (!write) return "failed";
          pending.push(write);
          offset += length;
        }
      } finally {
        reader.close();
      }
      return "working";
    };
  }
  function remove(name: string, size: number) {
    for (let offset = 0; offset < size; offset += block)
      store.remove(part(name, offset));
  }
  return { restore, save, remove };
}
