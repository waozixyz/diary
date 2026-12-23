import { sha256 } from "ziran/crypto/sha256";
import { fileLibrary } from "ziran/files/workspace";
import type { FileReader, FileWriter, Workspace } from "ziran/files/workspace";

/** Parts of fetched pictures, kept as the account's storage sent them: encrypted. */
export interface SealedParts {
  /** The whole part as a file, or undefined when it is not here. */
  path: (address: string, size: number) => string | undefined;
  open: (address: string, size: number) => FileReader | undefined;
  /** Undefined when it cannot be kept; the picture is shown all the same. */
  create: (address: string, size: number) => FileWriter | undefined;
  /** Makes room after a picture was kept: the oldest large ones go first. */
  kept: () => void;
  remove: (address: string) => void;
}

/** How much of the large pictures stays. Previews are small and always stay. */
const sealedLimit = 200 * 1024 * 1024;
const largePart = ".part";
const smallPart = ".small";

/** Every kept picture ends in .jpg; its record says what it really is. */
export function photoFileName(hash: string): string {
  return hash + ".jpg";
}

/** The pictures one journal keeps on this device, each named after its SHA-256. */
export interface PhotoFiles {
  /** Undefined where the system offers no folder that lasts, such as in a browser. */
  root: () => string | undefined;
  /** The whole picture, or undefined when it is not here. */
  path: (hash: string, size: number) => string | undefined;
  /** A new file of the folder, or undefined where there is none. */
  create: (name: string, size: number) => FileWriter | undefined;
  /** Deletes one file of the folder; one that is not there is fine. */
  remove: (name: string) => void;
  sealed: (small: boolean) => SealedParts;
  /** Deletes every sealed part whose address is not among these. */
  keepSealed: (addresses: () => Record<string, boolean>) => void;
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

  function sealedParts(files: Workspace, ending: string) {
    return files.list().filter((file) => file.name.slice(64) === ending);
  }

  /** Where a file lies that has all its bytes. */
  function whole(name: string, size: number): string | undefined {
    const files = folder();
    if (files === undefined) {
      return undefined;
    }
    try {
      const file = files.open(name, size);
      const complete = file.size() === size;
      file.close();
      return complete ? files.root() + "/" + name : undefined;
    } catch {
      return undefined;
    }
  }

  function remove(name: string) {
    try {
      folder()?.remove(name);
    } catch {
      // It was never written.
    }
  }

  function sealed(small: boolean): SealedParts {
    const ending = small ? smallPart : largePart;
    return {
      path: (address, size) => whole(address + ending, size),
      open(address, size) {
        try {
          const file = folder()?.open(address + ending, size);
          if (file === undefined || file.size() === size) {
            return file;
          }
          file.close();
        } catch {
          // It was not fetched yet.
        }
        return undefined;
      },
      create(address, size) {
        try {
          return folder()?.create(address + ending, size);
        } catch {
          return undefined;
        }
      },
      kept() {
        const files = small ? undefined : folder();
        if (files === undefined) {
          return;
        }
        const parts = sealedParts(files, largePart).sort(
          (left, right) => right.modified - left.modified
        );
        let total = 0;
        for (const part of parts) {
          total += part.size;
          if (total > sealedLimit) {
            remove(part.name);
          }
        }
      },
      remove: (address) => {
        remove(address + ending);
      }
    };
  }

  return {
    root: () => folder()?.root(),
    path: (hash, size) => whole(photoFileName(hash), size),
    create: (name, size) => folder()?.create(name, size),
    remove,
    sealed,
    keepSealed(addresses) {
      const files = folder();
      const parts =
        files === undefined
          ? []
          : sealedParts(files, smallPart).concat(sealedParts(files, largePart));
      const known = parts.length === 0 ? {} : addresses();
      for (const part of parts) {
        if (known[part.name.slice(0, 64)] !== true) {
          remove(part.name);
        }
      }
    },
    close() {
      library?.close();
      library = undefined;
      unavailable = true;
    }
  };
}
