# Changelog

## Unreleased

- Introduce Diary with a product-focused README and move usage, build and API
  details to linked documentation.
- Use Ziran's shared app-link protocol directly. Diary no longer depends on
  Habits or its unused Lumi dependency. Keep the installed v1 contract and
  persisted journal format compatible with existing consumers.
- Pin the complete SDK and Entity source dependency graph for reproducible
  standalone builds using the parent application's verified interfaces.
