# Changelog

## Unreleased

- Show save, photo, sign-in, loading, spelling and linked-activity messages as
  dismissible toasts at the top right instead of text inside the journal. A
  failed save stays available to retry, also while the calendar is open, and
  the linked-activity message waits for the first completed read. Label the
  dismiss button in every language.

- Start account management right after the journal first appears. The account
  button shows the profile picture again without opening the profile, and a
  person icon until a picture is available.

- Keep the calendar button visible while the calendar is open on Linux.

- Keep the cursor in place when another device changes the open day, so Insert
  time no longer writes at the start of the entry.

- Pin Entity 27f62ef and the settled SDK cohort. Correcting a word in the
  middle of an entry keeps the cursor there instead of jumping to the end.

- Document portable-runner editor checks and explicit Android runner execution;
  remove the scratch native-app build from the functional test instructions.

- Build one portable journal image before packaging for Android and document
  using the identical image with the native Linux runner. Preserve Diary's
  canonical Android package and installed-service identity.

- Open the local journal before constructing the first view and initialize its
  theme immediately. Check local typing, saving and reopening in the packaged
  portable journal without an account.

- Move Entity record encryption and seed derivation into the Entity package, preserving existing wire bytes.

- Check new paragraph breaks in the middle and at the end of a long pasted
  entry, removed again with Backspace, by keyboard and input method, in
  standalone Diary and Inner Breeze. Unchanged text is not saved again.

- Check repeated Enter and Backspace through autosaves and reopening the entry.

- Remove a whole line break with Backspace after pasting Windows text. Keep
  surrounding formatting intact when deleting consecutive blank lines.

- Defer photo scans and routine sync polling during typing. Keep long pasted
  entries responsive during repeated Backspace and check the saved text.

- Keep formatted text stable when moving the caret. Size paragraphs by their
  rendered lines and pass swipes through to the journal at field edges.

- Check that repeated Enter keeps the cursor visible in a long pasted
  paragraph with the keyboard open.

- Keep account synchronization off the journal screen. Remove the toolbar
  configuration button and dialog in standalone Diary and embedded journals.

- Move paper scanning out of Diary; preserve original handwriting, photos and
  older journal records when reading and editing entries.

- Keep Backspace responsive during composition, use one line per Enter, and
  keep navigation reachable when the Android keyboard opens or closes.

- Remove embedded printing and the dependency on Waozi Printing.
- Reorder toolbar items by dragging
  their handle, without separate up and down buttons.
- Save while typing after a two second pause instead of between words, and keep
  the calendar as it is when a save does not change which days have entries.
- Show scanning as unavailable in browsers instead of failing the web build.
- Place toolbar settings beside the date selector, use icon controls, and hide Camera by default.

- Recognize full English printed dates as well as ISO dates during scans.
- Add continuous paper scanning with per-date review, editable transcription,
  explicit append or replace, conflict refresh, and unsaved-review protection.
- Add configurable toolbar visibility and ordering with touch drag handles and
  accessible move buttons.
- Add scope-checked scan storage through the existing journal outbox, rejecting
  stale review documents and changes to the selected account.
- Preserve handwriting vectors separately from transcription, render them in the
  current theme color, and retain them through ordinary text edits and first sync.

- Introduce Diary with a product-focused README and move usage, build and API
  details to linked documentation.
- Use Ziran's shared app-link protocol directly. Diary no longer depends on
  Habits or its unused Lumi dependency. Keep the installed v1 contract and
  persisted journal format compatible with existing consumers.
- Pin the complete SDK and Entity source dependency graph for reproducible
  standalone builds using the parent application's verified interfaces.
