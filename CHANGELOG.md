# Changelog

Newest version first. Each entry lists the work that version covers; see `AGENTS.md`
(Versioning) for when to add to an entry and when to bump.

## 0.3.2

Cleanup pass (linter, large modules, comments). Ships to the server:

- Fix: the history endpoint returned a fixed TTR of 0 when `ttr_last_fixed` was `null` (and `NaN` when it was missing); it is now `null`
- Internal: ESLint with type-aware rules, shared club schedule helper instead of three copies
- Internal: large modules split into folders behind unchanged import paths, German code comments translated to English

## 0.3.1

Baseline entry, written when the changelog was introduced. Covers the work since tag `v0.3.0`:

- Device relay: the phone fetches cache misses and uploads them (`POST /api/relay`), incl. club logos and max age
- Upstream protection: budget planning per data kind, verification redirect pause, stale-first cache, Docker deployment
- Rating snapshots uploaded by the phone, grants moved into SQLite
- Andro ranking and placement endpoints, HTML fallbacks for club teams and team players
- Live match budget protection and a slim score endpoint
- Account deletion endpoint, share pages with open-in-app links, specific account errors
