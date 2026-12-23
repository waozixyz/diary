import { signal, viewport } from "ziran";
import { Dialog, DialogActions } from "ziran/ui/dialog";
import type { DiaryPhoto } from "./photo";

interface ShownPhoto {
  destination: string;
  name: string;
}

const shown = signal<ShownPhoto | undefined>(undefined);
let photo: DiaryPhoto | undefined;

/** Shows one photo of the open entry large. */
export function openViewer(
  destination: string,
  name: string,
  open: () => DiaryPhoto | undefined
) {
  closeViewer();
  photo = open();
  shown.value = { destination, name };
}

export function closeViewer() {
  photo?.close();
  photo = undefined;
  shown.value = undefined;
}

export function viewerBusy(): boolean {
  const state = photo?.status();
  return state === "fetching" || state === "decoding";
}

export function viewerFrame(): boolean {
  return photo !== undefined && photo.frame();
}

export function PhotoViewer(props: {
  label: string;
  closeLabel: string;
  removeLabel: string;
  unavailable: string;
  onRemove: (destination: string) => void;
}) {
  const current = shown.value;
  const source = photo?.source();
  const failed = photo === undefined || photo.status() === "failed";
  return (
    <div>
      {current === undefined ? undefined : (
        <Dialog
          id="diary-photo-viewer"
          open={() => shown.value !== undefined}
          label={() => (current.name === "" ? props.label : current.name)}
          width={() => Math.min(1200, viewport().width - 32)}
          onCancel={closeViewer}
          closeLabel={() => props.closeLabel}
        >
          {source === undefined ? (
            <div className="diary-photo-placeholder">
              {failed ? props.unavailable : ""}
            </div>
          ) : (
            <img
              className="diary-photo-large"
              src={source}
              alt={current.name === "" ? props.label : current.name}
              style={{ height: Math.max(160, viewport().height - 260) + "px" }}
            />
          )}
          <DialogActions>
            <button
              id="diary-photo-remove"
              className="mui-outlined"
              onClick={() => {
                closeViewer();
                props.onRemove(current.destination);
              }}
            >
              {props.removeLabel}
            </button>
          </DialogActions>
        </Dialog>
      )}
    </div>
  );
}
