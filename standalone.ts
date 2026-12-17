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
import type { DiaryJournal, DiaryWrite } from "./account";
import { dayName } from "./changes";
import type { DiaryInk } from "./handwriting";
import { diaryImporter, importEndpoint, importResultEndpoint } from "./import";
import { diaryLinkProvider } from "./links";
import { diaryScope, sameDiaryScope } from "./scope";
import type { DiaryScope } from "./scope";
import {
  closeDiaryDay,
  diaryDaySaved,
  diaryPhotoFrame,
  refreshDiaryGallery
} from "./view";

interface SelectedDiary extends LinkServiceSession {
  provider: LinkProvider & { refreshOpen: () => void };
  selection: DiaryScope;
  accountDocument?: string;
  servicePending: () => boolean;
  sync?: AccountSync;
  journal: DiaryJournal;
  changed: () => void;
}

export interface DiaryRuntime {
  achievementDays: DiaryJournal["achievementDays"];
  status: Signal<string>;
  dates: Signal<number[]>;
  initialProgress: Signal<number | undefined>;
  error: Signal<string>;
  scopeRevision: Signal<number>;
  scopeId: () => string | undefined;
  links: LinkProvider;
  frame: () => boolean;
  open: (day: number, reveal?: boolean) => Status;
  retry: () => void;
  scanRead: (day: number, scope: number) => string | undefined;
  scanSave: (
    day: number,
    scope: number,
    base: string,
    text: string,
    handwriting?: DiaryInk[]
  ) => DiaryWrite;
  service: (request: string) => string;
  serviceFrame: () => boolean;
}

function localStorageScope(user: string): AccountScope {
  return { owner: user, node: "local:breeze" };
}

export function startDiary(
  onOpen: () => void,
  selectedScope: (() => DiaryScope | undefined) | undefined
): DiaryRuntime {
  const identity = documents("entity"),
    storage = documents("diary");
  let device: DocumentStorage | undefined;
  const keyProvider = { generate, publicKey, sign, verify };
  const status = signal("pending"),
    dates = signal<number[]>([]),
    initialProgress = signal<number | undefined>(undefined),
    error = signal(""),
    scopeRevision = signal(0);
  let active: SelectedDiary | undefined;
  let checkedDocument: string | undefined, checkedKeys: AccountKeys | undefined;
  let revision = "";
  let signedOut = false;
  let openingDefault = false;
  // A review can close or change scope while a durable write is pending.
  // Finish its storage transaction independently of the camera panel lifecycle.
  let scanWrites: { poll: () => string; status: string }[] = [];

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

  function clear(next: string) {
    initialProgress.value = undefined;
    const previous = active;
    if (previous !== undefined) {
      active = undefined;
      spellingAccount(undefined);
      previous.sync?.stop();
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

  function connectLocal(selection: DiaryScope, user: string) {
    const scope = localStorageScope(user),
      journal = diaryAccount(localStorage(), scope);
    const refresh = () => show(journal.read());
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
      servicePending: () => false
    };
    refresh();
  }

  function connect(scope: AccountScope, accountDocument: string, keys: AccountKeys) {
    const journal = diaryAccount(storage, scope, keys.privateKey, diaryDaySaved);
    let reading = false,
      uploading = false,
      initialSync = true;
    const current = () => active !== undefined && active.provider === provider;
    function requestUpload() {
      uploading = true;
      sync.request();
    }
    const provider = diaryLinkProvider(
      journal,
      () => {
        select();
        return current();
      },
      refresh,
      requestUpload,
      {
        session: () => sync.session(),
        authorizeBlob: (namespace, address) => sync.authorizeBlob(namespace, address)
      },
      opened
    );
    provider.read = () => {
      if (!reading && initialSync) {
        reading = true;
        sync.request();
      }
      return journal.read();
    };
    function refresh() {
      show(journal.read());
    }
    initialProgress.value = -1;
    const sync = accountSync(
      scope.node,
      keys,
      identity,
      journal.store,
      current,
      (failure) => {
        reading = false;
        initialProgress.value = undefined;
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
        progress: (percent) => {
          if (initialSync) initialProgress.value = percent;
        }
      }
    );
    if (scope.node === spellingOrigin) {
      spellingAccount({
        keys,
        storage,
        session: () => sync.session(),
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
      sync,
      accountDocument,
      servicePending: () => reading || uploading,
      journal,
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
    if (current === undefined || !current.servicePending()) {
      return importing;
    }
    current.sync?.frame();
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

  function frame(): boolean {
    const before = status.value,
      progress = initialProgress.value,
      days = dates.value,
      issue = error.value,
      scope = scopeRevision.value;
    select();
    importer.frame();
    const current = active;
    if (current !== undefined) {
      current.sync?.frame();
    }
    const changed = diaryPhotoFrame();
    let scanChanged = false;
    const retained: { poll: () => string; status: string }[] = [];
    for (const write of scanWrites) {
      write.status = write.poll();
      if (write.status === "pending") retained.push(write);
      else scanChanged = true;
    }
    scanWrites = retained;
    return (
      changed ||
      scanChanged ||
      before !== status.value ||
      progress !== initialProgress.value ||
      days !== dates.value ||
      issue !== error.value ||
      scope !== scopeRevision.value
    );
  }

  return {
    scopeId: () => {
      select();
      return active === undefined ? undefined : JSON.stringify(active.selection);
    },
    status,
    initialProgress,
    dates,
    error,
    scopeRevision,
    scanRead: (day, scope) => {
      select();
      if (
        scope !== scopeRevision.value ||
        !diaryDaySaved() ||
        active === undefined ||
        dayName(day) === ""
      )
        return undefined;
      const result = active.journal.day(day);
      return result.status === "ok" || result.status === "missing"
        ? result.document
        : undefined;
    },
    scanSave: (day, scope, base, text, handwriting) => {
      select();
      const selected = active;
      if (
        scope !== scopeRevision.value ||
        !diaryDaySaved() ||
        selected === undefined ||
        dayName(day) === ""
      )
        return "unavailable";
      const result = selected.journal.save(day, base, text, handwriting);
      const done = (status: string) => {
        if (status === "ok" && active === selected) {
          selected.changed();
          selected.provider.refreshOpen?.();
          selected.sync?.request();
        }
        return status;
      };
      if (typeof result === "string") return done(result) as Status;
      const write = { poll: () => done(result()), status: "pending" };
      scanWrites.push(write);
      return () => write.status as Status | "pending";
    },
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
    open,
    retry,
    service,
    serviceFrame
  };
}
