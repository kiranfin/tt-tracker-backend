# Changelog

Newest version first. Each entry lists the work that version covers; see `AGENTS.md`
(Versioning) for when to add to an entry and when to bump.

## 0.3.1

Baseline entry, written when the changelog was introduced. Covers the work since tag `v0.3.0`:

- Device relay: the phone fetches cache misses and uploads them (`POST /api/relay`), incl. club logos and max age
- Upstream protection: budget planning per data kind, verification redirect pause, stale-first cache, Docker deployment
- Rating snapshots uploaded by the phone, grants moved into SQLite
- Andro ranking and placement endpoints, HTML fallbacks for club teams and team players
- Live match budget protection and a slim score endpoint
- Account deletion endpoint, share pages with open-in-app links, specific account errors
