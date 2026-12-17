# Changelog

## Unreleased

- Add configurable toolbar visibility and ordering with touch drag handles and
  accessible move buttons. Keep the print action next to the timestamp by default.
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
