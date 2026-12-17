# Changelog

## Unreleased

- Print your existing diary entries, or new blank pages, from the same print settings.
- Hide Print from the toolbar by default and reorder toolbar items by dragging
  their handle, without separate up and down buttons.
- Save while typing after a two second pause instead of between words, and keep
  the calendar as it is when a save does not change which days have entries.
- Put toolbar settings at the top right beside the date, and make Print a
  toolbar item you can show, hide and reorder. Opening Print no longer crashes
  on Android.
- Show scanning as unavailable in browsers instead of failing the web build.
- Place toolbar settings beside the date selector, use icon controls, hide Camera by default and keep Print inside settings.

- Use portable booklet collection/opening, confirm paper stock before output,
  and recognize full English printed dates as well as ISO dates during scans.
- Connect Diary and Lists to the shared Printing configuration and booklet output,
  starting with January 2027 and two days per A5 page.
- Add continuous paper scanning with per-date review, editable transcription,
  explicit append or replace, conflict refresh, and unsaved-review protection.
- Add configurable toolbar visibility and ordering with touch drag handles and
  accessible move buttons. Keep printing in the toolbar settings.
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
