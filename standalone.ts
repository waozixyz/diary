import { spellingAccount, spellingOrigin } from "./spelling";
import { parseJson, signal } from "ziran";
import type { Signal } from "ziran";
import { isObject } from "ziran/json/json";
import { generate, publicKey, sign, verify } from "ziran/mldsa44/keys";
import { readRecovery } from "ziran/mesh/recovery";
import type { AccountKeys } from "ziran/mesh/keys";
import { documents } from "ziran/storage/documents";
import type { AccountScope } from "ziran/storage/accounts";
import type { DocumentStorage } from "ziran/storage/documents";
import { profileStore } from "waozi/entity/profile";
import { accountSync } from "waozi/entity/inbe-sync";
import type { AccountSync } from "waozi/entity/inbe-sync";
import type { Status } from "ziran/rpc/reply";
import { createLinkService, installedLinksEndpoints } from "ziran/app/links";
import type {
  LinkOpen,
  LinkProvider,
  LinkRead,
  LinkServiceSession
} from "ziran/app/links";
import { acceptsDiary, diaryAccount, diaryId, diarySource } from "./account";
import type { DiaryBackupSource, DiaryJournal } from "./account";
import type { PhotoAccess } from "./photo";
import { diaryImporter, importEndpoint, importResultEndpoint } from "./import";
import { diaryLinkProvider } from "./links";
import { diaryScope, sameDiaryScope } from "./scope";
import { startPhotoUploads } from "./uploads";
import type { PhotoUploads } from "./uploads";
import type { DiaryScope } from "./scope";
import {
  closeDiaryDay,
  diaryDaySaved,
  diaryEditing,
  diaryPhotoDue,
  diaryPhotoFrame,
  diaryStorageFull,
  refreshDiaryGallery,
  saveDiaryDay
} from "./view";

interface SelectedDiary extends LinkServiceSession {
  provider: LinkProvider & { refreshOpen: () => void };
  selection: DiaryScope;
  accountDocument?: string;
  servicePending: () => boolean;
  exchange?: AccountExchange;
  access?: PhotoAccess;
  journal: DiaryJournal;
  changed: () => void;
  /** Shows what another window or process wrote. */
  follow: () => void;
}

/** All traffic of an open journal with its account. */
interface AccountExchange {
  frame: (photos: boolean) => void;
  /** Ends or resumes it at once when the host has switched it. */
  follow: () => void;
  due: () => number;
  stop: () => void;
}

export interface DiaryRuntime {
  achievementDays: DiaryJournal["achievementDays"];
  status: Signal<string>;
  dates: Signal<number[]>;
  error: Signal<string>;
  scopeRevision: Signal<number>;
  links: LinkProvider;
  frame: () => boolean;
  due: () => number;
  open: (day: number, reveal?: boolean) => Status;
  retry: () => void;
  /** What a backup works with; undefined while no journal is open. */
  backup: () => DiaryBackupSource | undefined;
  service: (request: string) => string;
  serviceFrame: () => boolean;
}

// An account chosen in another app appears within this many milliseconds.
const selectionInterval = 250;

function localStorageScope(user: string): AccountScope {
  return { owner: user, node: "local:breeze" };
}

export function startDiary(
  onOpen: () => void,
  selectedScope: (() => DiaryScope | undefined) | undefined,
  syncEnabled: () => boolean = () => true
): DiaryRuntime {
  const identity = documents("entity"),
    storage = documents("diary");
  let device: DocumentStorage | undefined;
  const keyProvider = { generate, publicKey, sign, verify };
  const status = signal("pending"),
    dates = signal<number[]>([]),
    error = signal(""),
    scopeRevision = signal(0);
  let active: SelectedDiary | undefined;
  let checkedDocument: string | undefined, checkedKeys: AccountKeys | undefined;
  let revision = "";
  let signedOut = false;
  let openingDefault = false;
  let nextSelection = 0;
  let selectedChanges: number | undefined;
  let requestedScope: DiaryScope | undefined;
  function localStorage(): DocumentStorage {
    const existing = device;
    if (existing !== undefined) {
      return existing;
    }
    const created = documents("diary-local");
    device = created;
    return created;
  }

  // Entity writes account.key atomically. Validate the exact selected bytes
  // once per selection and reread the current preferred node from its profile.

  function selectAccount(text: string): AccountKeys | undefined {
    if (text !== checkedDocument) {
      const result = readRecovery(text, keyProvider);
      checkedDocument = text;
      checkedKeys = result.ok ? result.recovery.keys : undefined;
    }
    return checkedKeys;
  }

  function select() {
    const requested =
      selectedScope === undefined ? undefined : diaryScope(selectedScope());
    requestedScope = requested;
    nextSelection = Date.now() + selectionInterval;
    // Counted before the reads, so a change during them selects again.
    selectedChanges = identity.changes?.();
    signedOut = false;
    if (!identity.ready() || !storage.ready()) {
      checkedDocument = undefined;
      checkedKeys = undefined;
      clear(identity.failed() || storage.failed() ? "failed" : "pending");
      return;
    }
    const selection = identity.read("account.key");
    if (!selection.ok || selection.missing) {
      checkedDocument = undefined;
      checkedKeys = undefined;
      signedOut = selection.ok;
      if (!signedOut) {
        clear("failed");
        return;
      }
      // Standalone opens the same guest journal as Breeze. Keep an explicit
      // local journal selected by an installed link until the account changes.
      const previous = active;
      let local = requested;
      if (selectedScope === undefined) {
        if (previous !== undefined && previous.selection.localUser !== undefined) {
          return;
        }
        local = { owner: "", node: "", localUser: "breeze.guest" };
      }
      const user = local?.localUser;
      if (local === undefined || user === undefined) {
        clear("guest");
      } else if (!localStorage().ready()) {
        clear(localStorage().failed() ? "failed" : "pending");
      } else if (previous === undefined || !sameDiaryScope(previous.selection, local)) {
        clear("pending");
        connectLocal(local, user);
      }
      return;
    }
    const keys = selectAccount(selection.text);
    if (keys === undefined) {
      clear("failed");
      return;
    }
    const owner = keys.accountId;
    const profile = profileStore(identity, owner).read();
    const node = profile.ok ? profile.value.nodes[profile.value.preferred] : "";
    if (node === undefined || node === "") {
      clear("failed");
      return;
    }
    const scope = { owner, node };
    if (
      selectedScope !== undefined &&
      (requested === undefined || !sameDiaryScope(requested, scope))
    ) {
      clear("guest");
      return;
    }
    const previous = active;
    if (
      previous !== undefined &&
      previous.accountDocument === selection.text &&
      previous.scope.owner === owner &&
      previous.scope.node === node
    ) {
      return;
    }
    clear("pending");
    connect(scope, selection.text, keys);
  }

  // Reading the account goes through storage, too slow to repeat on every frame.
  // Storage reports a changed account. Look on a timer only where it can't.
  function accountUnchanged(): boolean {
    const changes = identity.changes?.();
    return (
      (status.value === "ok" || status.value === "guest") &&
      changes !== undefined &&
      changes === selectedChanges
    );
  }

  function selectionDue(): boolean {
    if (status.value === "pending") {
      return true;
    }
    if (selectedScope !== undefined) {
      const requested = diaryScope(selectedScope());
      if (
        requested === undefined || requestedScope === undefined
          ? requested !== requestedScope
          : !sameDiaryScope(requested, requestedScope)
      ) {
        return true;
      }
    }
    if (accountUnchanged()) {
      return false;
    }
    const time = Date.now();
    return time >= nextSelection || time < nextSelection - selectionInterval;
  }

  function clear(next: string) {
    const previous = active;
    if (previous !== undefined) {
      active = undefined;
      spellingAccount(undefined);
      previous.exchange?.stop();
      closeDiaryDay();
      previous.journal.release();
      dates.value = [];
      error.value = "";
      revision = "";
      scopeRevision.value++;
    }
    status.value = next;
  }

  function show(result: LinkRead) {
    const data = result.data;
    status.value = result.status;
    if (data === undefined && revision !== "") {
      dates.value = [];
      revision = "";
    }
    if (data !== undefined && revision !== data.revision) {
      revision = data.revision;
      const next: number[] = [];
      for (let i = data.days.length - 1; i >= 0; i--) {
        next.push(data.days[i].local_date);
      }
      const current = dates.value;
      let same = current.length === next.length;
      for (let i = 0; same && i < next.length; i++) {
        same = current[i] === next[i];
      }
      if (!same) {
        dates.value = next;
      }
    }
  }

  function opened() {
    error.value = "";
    if (!openingDefault) {
      onOpen();
    }
  }

  // Another window or process can write the same journal. Unsaved typing goes
  // first: its save reads the stored entry again.
  function followJournal(
    source: DocumentStorage,
    journal: DiaryJournal,
    changed: () => void
  ): () => void {
    let seen = source.changes?.();
    return () => {
      const count = source.changes?.();
      if (count === undefined || count === seen || !diaryDaySaved() || diaryEditing()) {
        return;
      }
      seen = count;
      const before = journal.achievementDays()?.revision;
      journal.reload();
      if (journal.achievementDays()?.revision !== before) {
        changed();
        refreshDiaryGallery();
      }
    };
  }

  function connectLocal(selection: DiaryScope, user: string) {
    const scope = localStorageScope(user),
      journal = diaryAccount(localStorage(), scope);
    const refresh = () => show(journal.read());
    const follow = followJournal(localStorage(), journal, () => {
      provider.refreshOpen();
      refresh();
    });
    const provider = diaryLinkProvider(
      journal,
      () => {
        select();
        return signedOut && active?.provider === provider;
      },
      refresh,
      () => {},
      undefined,
      opened
    );
    active = {
      scope,
      selection,
      provider,
      journal,
      changed: refresh,
      follow,
      servicePending: () => false
    };
    refresh();
  }

  function connect(scope: AccountScope, accountDocument: string, keys: AccountKeys) {
    const journal = diaryAccount(storage, scope, keys.privateKey, diaryDaySaved);
    let reading = false,
      uploading = false,
      initialSync = true;
    /** Undefined while the host keeps Diary from the account. */
    let sync: AccountSync | undefined;
    let uploads: PhotoUploads | undefined;
    let ending = false;
    const current = () => active !== undefined && active.provider === provider;
    const follow = followJournal(storage, journal, () => {
      provider.refreshOpen();
      refresh();
    });
    function requestUpload() {
      if (sync !== undefined) {
        uploading = true;
        sync.request();
      }
    }
    const access: PhotoAccess = {
      paused: () => !syncEnabled(),
      session: () => (syncEnabled() ? sync?.session() : undefined),
      authorizeBlob: (namespace, address, action) =>
        syncEnabled() ? sync?.authorizeBlob(namespace, address, action) : undefined
    };
    const provider = diaryLinkProvider(
      journal,
      () => {
        select();
        return current();
      },
      refresh,
      requestUpload,
      access,
      opened
    );
    provider.read = () => {
      if (!reading && initialSync && sync !== undefined) {
        reading = true;
        sync.request();
      }
      return journal.read();
    };
    function refresh() {
      show(journal.read());
    }
    function startSync(): AccountSync {
      return accountSync(
        scope.node,
        keys,
        identity,
        journal.store,
        current,
        (failure) => {
          reading = false;
          // Mesh schedules its own retries. A network failure says nothing about
          // the local journal and must not replace it with an error screen.
          if (failure) {
            uploading = false;
            return;
          }
          initialSync = false;
          provider.refreshOpen();
          refreshDiaryGallery();
          const outbox = journal.store.uploads(1);
          if (outbox.status === "ok") {
            uploading = outbox.writes.length > 0;
          }
          refresh();
        },
        {
          accepts: acceptsDiary,
          open: journal.openRecord,
          seal: journal.sealRecord
        }
      );
    }
    function stopSync() {
      uploads?.stop();
      sync?.stop();
      uploads = undefined;
      sync = undefined;
      reading = uploading = false;
    }
    const exchange: AccountExchange = {
      follow() {
        const enabled = syncEnabled();
        if (enabled && sync === undefined) {
          sync = startSync();
          uploads = startPhotoUploads(
            journal.uploads,
            access,
            requestUpload,
            diaryStorageFull
          );
        } else if (!enabled && sync !== undefined) {
          stopSync();
          ending = true;
        }
        // A write to this device that had begun still ends, and may bring a day.
        if (ending && !journal.writing()) {
          ending = false;
          provider.refreshOpen();
          refreshDiaryGallery();
          refresh();
        }
      },
      frame(photos) {
        sync?.frame();
        if (photos) {
          uploads?.frame();
        }
      },
      due() {
        if (ending || syncEnabled() !== (sync !== undefined)) {
          return 0;
        }
        return Math.min(sync?.due() ?? Infinity, uploads?.due() ?? Infinity);
      },
      stop: stopSync
    };
    exchange.follow();
    if (scope.node === spellingOrigin) {
      spellingAccount({
        keys,
        storage,
        session: access.session,
        current: () => {
          select();
          return current();
        }
      });
    }
    active = {
      scope,
      selection: scope,
      provider,
      exchange,
      access,
      accountDocument,
      servicePending: () => reading || uploading,
      journal,
      follow,
      changed: () => {
        refresh();
        if (journal.store.uploads(1).writes.length > 0) {
          requestUpload();
        }
      }
    };
    refresh();
  }

  const links = createLinkService("diary", () => active);
  const importer = diaryImporter(storage, (scope) => {
    const user = scope.localUser;
    const selected = active;
    const current =
      selected !== undefined && sameDiaryScope(selected.selection, scope)
        ? selected
        : undefined;
    let destination: DiaryJournal | undefined;
    if (current !== undefined) {
      destination = current.journal;
    } else if (user !== undefined && signedOut && localStorage().ready()) {
      destination = diaryAccount(localStorage(), localStorageScope(user));
    }
    if (destination === undefined) {
      return undefined;
    }
    const journal = destination;
    return {
      result: journal.importResult,
      write: (key, rows, syncEnabled) => {
        select();
        if (
          user === undefined || selectedScope !== undefined
            ? active !== current
            : !signedOut
        ) {
          return "retry";
        }
        return journal.importRows(key, rows, syncEnabled);
      },
      close: (result) => {
        if (current === undefined) {
          journal.release();
        }
        const latest = active;
        if (
          result === "ok" &&
          latest !== undefined &&
          sameDiaryScope(latest.selection, scope)
        ) {
          latest.journal.reload();
          // Today opens before the first import is done, so show what came in.
          latest.provider.refreshOpen();
          refreshDiaryGallery();
          latest.changed();
        }
      }
    };
  });

  function service(request: string): string {
    if (request === "api") {
      return links(request);
    }
    const parsed = parseJson(request),
      envelope = parsed.value;
    if (
      !parsed.ok ||
      !isObject(envelope) ||
      typeof envelope.endpoint !== "string" ||
      typeof envelope.request !== "string"
    ) {
      return '{"status":"invalid"}';
    }
    const scope = diaryScope(envelope.scope);
    if (scope === undefined) {
      return '{"status":"unavailable"}';
    }
    select();
    if (selectedScope !== undefined) {
      const selected = active;
      if (selected === undefined || !sameDiaryScope(selected.selection, scope)) {
        return '{"status":"unavailable"}';
      }
    }
    const endpoint = envelope.endpoint;
    if (endpoint === importEndpoint || endpoint === importResultEndpoint) {
      return JSON.stringify({
        status: importer.request(endpoint, scope, envelope.request)
      });
    }
    const user = scope.localUser;
    if (user === undefined) {
      const selected = active;
      return selected !== undefined && selected.selection.localUser === undefined
        ? links(request)
        : '{"status":"unavailable"}';
    }
    if (!signedOut || !localStorage().ready()) {
      return '{"status":"unavailable"}';
    }
    if (
      endpoint !== installedLinksEndpoints.links &&
      endpoint !== installedLinksEndpoints.openLink &&
      endpoint !== installedLinksEndpoints.describeLinks
    ) {
      return '{"status":"invalid"}';
    }
    if (active === undefined || !sameDiaryScope(active.selection, scope)) {
      clear("pending");
      connectLocal(scope, user);
    }
    return links(
      JSON.stringify({
        endpoint,
        request: envelope.request,
        scope: localStorageScope(user)
      })
    );
  }

  function serviceFrame(): boolean {
    select();
    const importing = importer.frame();
    const current = active;
    current?.exchange?.follow();
    if (current === undefined || !current.servicePending()) {
      return importing;
    }
    current.exchange?.frame(false);
    return importing || current.servicePending();
  }

  function open(day: number, reveal = true): Status {
    openingDefault = !reveal;
    let result: Status = "unavailable";
    try {
      result = openLink({
        app: "diary",
        source: diarySource,
        id: diaryId,
        local_date: day
      });
    } finally {
      openingDefault = false;
    }
    if (reveal || result !== "unavailable") {
      error.value = result;
    }
    return result;
  }

  function openLink(link: LinkOpen): Status {
    if (link.app !== undefined && link.app !== "diary") {
      return "invalid";
    }
    select();
    const selected = active;
    const providerOpen = selected === undefined ? undefined : selected.provider.open;
    return providerOpen === undefined ? "unavailable" : providerOpen(link);
  }

  const scopedLinks: LinkProvider = {
    id: "diary",
    source: diarySource,
    read: () => {
      select();
      const selected = active;
      return selected === undefined
        ? { status: "unavailable" }
        : selected.provider.read();
    },
    open: openLink
  };

  function retry() {
    select();
    const selected = active;
    if (selected !== undefined) {
      selected.journal.reload();
      selected.changed();
    }
  }

  function backup(): DiaryBackupSource | undefined {
    select();
    const selected = active;
    return selected === undefined
      ? undefined
      : {
          journal: selected.journal,
          access: selected.access,
          current: () => {
            if (selectionDue()) {
              select();
            }
            return active === selected;
          },
          saved: saveDiaryDay,
          changed: () => {
            selected.provider.refreshOpen();
            refreshDiaryGallery();
            selected.changed();
          }
        };
  }

  function frame(): boolean {
    const before = status.value,
      days = dates.value,
      issue = error.value,
      scope = scopeRevision.value;
    if (selectionDue()) {
      select();
    }
    importer.frame();
    const current = active;
    current?.follow();
    current?.exchange?.follow();
    // Transport runs independently. Defer polling and applying routine Mesh
    // replies while typing. Explicit service requests keep their own pump.
    if (current !== undefined && !diaryEditing()) {
      current.exchange?.frame(true);
    }
    const changed = diaryPhotoFrame();
    return (
      changed ||
      before !== status.value ||
      days !== dates.value ||
      issue !== error.value ||
      scope !== scopeRevision.value
    );
  }

  function due(): number {
    if (status.value === "pending" || importer.pending()) {
      return 0;
    }
    return Math.min(
      accountUnchanged() ? Infinity : nextSelection,
      active?.exchange?.due() ?? Infinity,
      diaryPhotoDue()
    );
  }

  return {
    status,
    dates,
    error,
    scopeRevision,
    achievementDays: () => {
      select();
      const selected = active;
      if (selected === undefined) {
        return undefined;
      }
      const data = selected.journal.achievementDays();
      return data === undefined
        ? undefined
        : {
            ...data,
            revision: String(scopeRevision.value) + "/" + data.revision
          };
    },
    links: scopedLinks,
    frame,
    due,
    open,
    retry,
    backup,
    service,
    serviceFrame
  };
}
