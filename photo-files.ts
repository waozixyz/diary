import { sha256 } from "ziran/crypto/sha256";
import { fileLibrary } from "ziran/files/workspace";
import type { Workspace } from "ziran/files/workspace";

/** The pictures one journal keeps on this device, each named after its SHA-256. */
export interface PhotoFiles {
  /** Undefined where the system offers no folder that lasts, such as in a browser. */
  root: () => string | undefined;
  /** The whole picture, or undefined when it is not here. */
  path: (hash: string, size: number) => string | undefined;
  /** Deletes one file of the folder; one that is not there is fine. */
  remove: (name: string) => void;
  close: () => void;
}

export function photoFiles(owner: string, node: string): PhotoFiles {
  let library: Workspace | undefined;
  let unavailable = false;

  // Most journals never open a picture; look for the folder when one does.
  function folder(): Workspace | undefined {
    if (library === undefined && !unavailable) {
      try {
        library = fileLibrary("diary-" + sha256(owner + "\n" + node).slice(0, 40));
      } catch {
        unavailable = true;
      }
    }
    return library;
  }

  return {
    root: () => folder()?.root(),
    path(hash, size) {
      const files = folder();
      if (files === undefined) {
        return undefined;
      }
      const name = hash + ".jpg";
      try {
        const file = files.open(name, size);
        const whole = file.size() === size;
        file.close();
        return whole ? files.root() + "/" + name : undefined;
      } catch {
        return undefined;
      }
    },
    remove(name) {
      try {
        folder()?.remove(name);
      } catch {
        // It was never written.
      }
    },
    close() {
      library?.close();
      library = undefined;
      unavailable = true;
    }
  };
}
