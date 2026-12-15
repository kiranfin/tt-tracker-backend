# Architecture

The backend is a defensive proxy for myTischtennis (myTT). The main goal is to send as few requests to
myTT as possible and to always have an answer, even when myTT is slow, down or blocking the server IP.

## Layers

The direction is fixed, nothing takes a shortcut:

```
routes -> services -> cache | (mytt -> upstream)
```

```
src/
  routes/       HTTP only: validate input, call a service, send { data, meta }
  services/     one module per area (search, club, league, team, meeting, rating, events, ...):
                build the cache key, read through the cache with a policy, build the meta
  policies.ts   one table: DataKind -> freshness, stale limit, empty handling, priority
  cacheKeys.ts  every cache key builder
  cache/        ResilientCache (in-flight dedupe, stale fallback), persistence to Postgres (cache_entries)
  mytt/         source layer: fetch, parse, validate with zod. No cache, no session handling
  sources/      fallback helpers (fetchWithFallback, html/ page parsing), plausibility checks
  upstream/     the only way to myTT: queue, rate window, circuit breakers, challenge detection
  store/        Postgres access (grants, snapshots, finished match reports, opponent ratings)
  db/           Kysely client, schema types, migrations (schema `ttr`), status
```

`test/architecture.test.ts` enforces the rules that are easy to break:

- `routes/` imports nothing from `mytt/`, `upstream/`, `cache/` and not `utils/responseMeta`
- `mytt/` imports nothing from `cache/`, `services/`, `routes/`
- `upstream/` and `cache/` do not import upwards

A route that needs something from myTT asks a service. If a service needs a value from the cache inside a
source function (for example the resolved Andro club number), it passes a small store into the `mytt/`
function (`ResolvedAndroClubNrStore`), the source layer itself never sees the cache.

## Persistence

The backend keeps no state of its own: no volume, a read only file system, no `fs` or SQLite import in `src/` (`test/architecture.test.ts` enforces that, the only exception is the one-time `db/importLegacy.ts`). Everything durable is in Postgres, the log goes to stdout.

- **Access:** Kysely on `pg`. `db/client.ts` builds the pool (max 10, `statement_timeout` 5 s) and puts every table in the schema `ttr`. Values always travel as parameters.
- **Schema:** TypeScript migrations in `db/migrations/`, registered in `db/migrations/index.ts` (no file system lookup). The compose service `migrate` applies them with the owner role before the backend starts. To change the schema, add `000N_name.ts`, register it and extend `db/schema.ts`. Never edit a migration that ran on a server.
- **Roles:** `postgres` only for the init script, `ttr_owner` owns the schema (migrate, backup), `ttr_app` has SELECT, INSERT, UPDATE and DELETE and cannot create anything. The backend runs as `ttr_app`.
- **Tables:** `users`, `password_resets`, `mytt_grants`, `mytt_snapshots` (all with foreign keys to `users` and `ON DELETE CASCADE`, so deleting an account is one `DELETE`), `meetings`, `opponent_ratings`, `cache_entries`, `canary_snapshots` (last 30 pages).
- **Times:** `timestamptz` in the database. The store layer converts, so grants keep ISO strings and snapshots, meetings and ratings keep epoch milliseconds outwards. IDs are `text`.
- **Errors:** `db/errors.ts` maps connection errors to `StoreUnavailableError` (503 `STORE_UNAVAILABLE`, for accounts `ACCOUNT_STORE_UNAVAILABLE`) and unique violations to `UsernameAlreadyExistsError` / `EmailAlreadyExistsError`. With the database down, public routes still answer from the cache.
- **Cache:** the map in memory stays the main copy, so the cache API is synchronous. `cache/persistence.ts` replaces the table content every 5 minutes and on shutdown, only when something changed. A change counter makes sure a write that overlaps with new entries is not marked as saved.
- **Daily job:** `services/jobs.ts` removes old meetings and ratings, snapshots without a living grant and used or expired reset tokens.
- **Rate limit for password resets** stays in memory on purpose.
- **Tests** run on PGlite (Postgres in memory, `test/db.ts`), no Docker needed.

## Data policies

`src/policies.ts` is the only place where TTLs live. Each `DataKind` has a `Policy`:

| Field        | Meaning                                                                          |
|--------------|----------------------------------------------------------------------------------|
| `fresh`      | How long an entry is served straight from the cache. A function can decide by value (live match: 60 s, planned: until it starts, completed: 7 days) |
| `schedule`   | Refresh by match schedule: fresh until the end of the next match in the data (start plus 3 hours), capped at `max` (24 h, club schedule 12 h). While a match is running, every 10 minutes. Table and balances have no dates and take the window from the cached schedule of the same league or team (without it they keep `fresh`) |
| `isEmpty`    | Marks an empty result (season not started, format moved). Held for `emptyFresh` (default 2 minutes) at most |
| `staleMax`   | How long an expired entry stays usable: as answer for stale-while-revalidate and as fallback when myTT fails |
| `serverFresh`| Only when the server pays (no device relay): an entry stays fresh at least this long after it was fetched. A live match is held for 3 minutes instead of 1, so one live match costs the server at most 10 fetches per 30 minutes. With a relay the phone pays and `fresh` applies. `readThrough` gets it as `minFreshMs`; `maxAgeMs` still wins |
| `swr`        | Serve an expired entry at once and refresh it in the background. Off for live data (matches) and the personal TTR paths |
| `priority`   | Queue priority of the load, `interactive` or `background`                        |

Services call `readByPolicy({ kind, key, load })` (`services/read.ts`). It returns `{ value, meta }`, the
route sends `{ data: value, meta }`. `meta` has `source` (`cache`, `upstream`, `html`, `stale`), `origin` and
`fetchedAt`, plus extra fields where a route needs them.

## Stale-while-revalidate

Only a real cache miss waits for myTT. An expired entry that is still within `staleMax` is returned
immediately (`source: "cache"` with its real `fetchedAt`), and one refresh runs in the background through
the queue (`runInBackground`, in-flight dedupe, so many readers cause one request). If the refresh fails
the old entry stays and the source is retried after `CACHE_FAILED_LOAD_RETRY_MS` (answers then say `stale`).

Work nobody waits for goes through `services/jobs.ts` (one job per key, one after another, background
priority): missing club logos (`/api/clubs/logos` only answers from the cache and lists the rest in
`meta.pending`) and the search for the Andro club number. Nothing is planned during a challenge or
when the background budget is used up.

## Andro ranking (whole list and placement)

`GET /api/rankings/andro` and `GET /api/rankings/andro/placement` (`routes/rankingRoutes.ts`, `services/androRanking.ts`,
`mytt/androRanking.ts`, pure math in `rating/placementWindow.ts`). Data kind `ANDRO_RANKING` (12 h, refreshable, an empty
chunk is rechecked after 30 min), key `andro-ranking:<country>:<gender>:<association>:<birth>:<ttr>:<period>:<chunk>`.

- **Source facts (checked 2026-12-03, without login):** the page needs `all-players=on`, otherwise it returns no rows.
  `gender` takes `m` or `w` (`male` is read as all). The German list is `country=Deutschland` plus `germans-ranking=on`
  (`country=DE` filters nothing). Every filter shows at most `maxRows` (300) rows, at 100 rows per request. Equal Q-TTR
  gets consecutive places (`position` in the filter, `germanRank`, `germanSexRank` overall), the places have small gaps.
  `as=<pattern>` (association) only filters together with `country=Deutschland` and then reports one page of 100 rows.
- **List:** the app page (20 rows, 15 pages) maps to chunk `ceil(page / 5)` of 100 rows. Pages 1 to 5 cost one request,
  all 15 at most three. The association list for the filter menu comes with every chunk.
- **Placement:** the own row comes from the club list (`lookupPublicPlayer`, usually cached, so `ranks` on the public
  rating also cost nothing). The neighbours sit in the group with `ttr-range = q;q` (German list, chosen gender): its first
  row gives the start place, own place minus start place is the position in the group, which gives the chunk. Missing rows
  at the top or bottom come from the group with Q-TTR + 1 (last chunk) or Q-TTR - 1 (first chunk). At most three requests
  (all cached), rows that do not fit in are left out. A player behind row 300 of the group gets only the own row
  (`beyond_limit`). Follows the gender filter only, a player of the other gender gets `in_filter: false`.

## Personal data and sharing

Data that needs a myTT login is fetched by the phone only, with the cookie on the device. The server holds
no cookie at all. When a user shares their rating with another app user (a grant), the
phone uploads the last data it got from myTT as a snapshot:

- `PUT /api/me/mytt/snapshots` takes the raw myTT history (checked against `PlayerTtrHistoryResponseSchema`),
  at most once an hour per user (a new grant lifts the limit once), only while a live grant exists, size
  limited. The first upload binds the user to that player id, another id needs `replacePlayer`.
- `GET /api/shared/players/:nuid` returns the snapshot to a receiver whose grant allows it:
  `ttr:read` gives the current rating, `ttr_history:read` the history. Always with `fetchedAt` and the owner name.
- The snapshot is deleted as soon as the last grant is revoked (and with the account). An expired grant stops
  serving the snapshot and the upload rules (`NOT_SHARING`) refuse new data. The daily maintenance job
  (`services/jobs.ts`) deletes the snapshots of owners who share nothing anymore.
- An upload runs in one transaction under a row lock on the user (`SELECT ... FOR NO KEY UPDATE`), so two parallel
  uploads cannot both pass the once per hour limit.
- Grants live in Postgres (`store/grantStore.ts`), snapshots in `store/snapshotStore.ts`, the rules in
  `services/snapshots.ts`, the grant rules in `services/grants.ts`.

The old server cookie routes are gone. `PUT /api/me/mytt/cookie` and `GET /api/players/:nuid/ttr`,
`/ttr-history`, `/head-to-head` and `/api/players/:left/compare/:right` answer `410 APP_UPDATE_REQUIRED`.
`DELETE /api/me/mytt/cookie` stays as a no-op (`{ ok: true }`) and `GET /api/me/mytt/status` always returns
`ownSession: null`, so old app versions keep working. The server stores no cookie and no session secret.

## Adding a new kind of data

1. **Source** in `mytt/`: fetch with `getJsonFromMytt` / `getRouteDataWithHtmlFallback`, no caching.
2. **Schema** in `schemas.ts` (zod). Add a plausibility check in `sources/validate.ts` if wrong data could look valid.
3. **Policy** in `policies.ts` (new `DataKind`) and a key builder in `cacheKeys.ts`. Add a line to `test/policies.test.ts`.
4. **Service** in `services/` that calls `readByPolicy`, then a **route** in `routes/` that validates input,
   calls the service and sends the result. Errors go through `handleApiError`.

## HTML twins of API data

Some data has a second way to be read from the myTT website (`sources/html/`, `fetchWithFallback`). It is used only
when the API fails (5xx, network error, breaker open because of an outage). Both ways share the same quota, so
this adds resilience, not budget. 4xx, 429, challenges and relay requests never fall back.

- **League table, league schedule, ...**: see `mytt/league.ts` (`getRouteDataWithHtmlFallback`).
- **Match report (`getMeetingLive`)**: the page `.../gruppe/<id>/spielbericht/<meetingId>/<name>` embeds the same
  report under `loaderData[<route id>].meetingReport` (the API wraps it as `data`). The loader ignores association,
  season, league, group and name, only the meeting id counts, so `buildMeetingReportPagePath` uses placeholders and the
  fallback needs no context. `meetingReportToApiResponse` maps it to `{ data }` so the existing schema applies.
  `meta.origin` is `html`. A completed report from the page is stored like any other. Not verified: how up to date the
  page is for a running match compared with the API. Fixture: `test/fixtures/meeting-report-loader.json`.
- **Club teams (`getClubTeams`)**: the club page `.../verein/<clubNr>/x/mannschaften` has the same rows as
  `/api/ttr/teams` under `data.teams_list.club_teams`, plus `team_nr` and `contest_type`. The list is always the
  current one, whatever season is in the path. The loader also reads match dates from the NU feed and returns
  `data: null` (PT500) when that feed fails, then the fallback fails too (`sources/html/clubTeams.ts`).
- **Team players (`getTeamPlayers`)**: the route only knows the team id, the lineup lives at the club. The fallback
  reads (1) the team info page with placeholders (only the team id counts) for club and association, (2) the club
  teams for `team_nr` and `contest_type`, from the cache if it holds a list from the club page, else from the club
  page (never the API, it is down), (3) the lineup `.../verein/<clubNr>/x/meldungendetails/<contest>/<vr|rr>`
  filtered to the team and mapped to the API fields (`firstname`, `lastname`, `internal_id`, `rank`). From January
  on, `rr` and `vr` load in parallel because the `rr` lineup stays empty until it is approved. The first half with
  players wins, also when the other page failed. Empty and failed together is an error, not an empty list. With the
  device relay this is at most four rounds, the app's limit, with no slack.
- The club page list goes into the cache under the `CLUB_TEAMS` key (origin `html`, read even when expired), the
  lineup under `CLUB_LINEUP` (one hour, fresh only). Both hold for every team of the club, so a second team of the
  same club costs only API and team info. Without this, a club with eight teams cost 8 club pages and 8 to 16
  lineups during an outage.
- Not covered on purpose: search (falls back to `knownSearch`), personal TTR, TTR history and head-to-head (login
  only, cached), simple team schedule (not used by the app).
- A relay request of the fallback (`RelayRequiredError`) is passed through by `fetchWithFallback`, otherwise the
  app would get the API error instead of `RELAY_REQUIRED` and the server would fetch the page itself. A relay miss
  is not counted as a failed source in the source statistics.
- Test the fallback locally with `MYTT_FORCE_API_FAILURE=true` (never in production).

## Upstream protection

Everything that reaches myTT goes through `upstream/fetch.ts`:

- a queue with limited parallelism and spacing, user requests go before background work
- a rolling 30 minute budget (`MYTT_BUDGET_PER_30MIN`, default 90 of myTT's 360). Background work may use
  60 percent of it (`MYTT_BACKGROUND_SHARE`), the rest is left for cache misses a user waits for
- a cap per data kind inside that budget (`MYTT_BUDGET_MEETING_PER_30MIN`, default 30 for `MEETING`), so live
  matches can never use up the whole budget. The cap only counts what the server pays itself (relay answers never
  pass the budget). When it is reached the load fails with `kind_budget_exhausted` (429 `RATE_LIMITED`, `reason` in the
  error body, "Live Stände sind gerade gedrosselt"), and the cache serves the last score as `stale`. Other kinds keep
  at least 60 of 90. `RequestWindow` takes `kindLimits`, `acquireUpstreamSlot` reads the kind from `upstream/dataKind.ts`
- throttle: 2 requests in parallel, at least 1 second apart (background work takes at most one slot)
- one circuit breaker per lane (`api` and `site`)
- a real quota 429 (with `ratelimit` header) pauses both lanes until the window resets
- a redirect to `/verify` (captcha) is a challenge, not a rate limit: both lanes pause for 6 hours, then
  exactly one probe request goes out, every new challenge doubles the pause up to 24 hours
- the canary runs at most daily and is skipped during a challenge, with an open breaker or a tight budget
- `/debug/status` shows breaker state, queue, budget, cache, db (status, latency, migration, row counts), background jobs and the challenge state. Under `data` it breaks the cache and the budget down per data kind: entries, fresh and stale count, age, the next refresh and how many upstream requests the kind caused in the last 30 minutes (interactive and background). `services/read.ts` tags every load with its kind (`upstream/dataKind.ts`) for that
- `/debug/status` shows `serverLimit` and `serverUsed` per capped kind (`data.kinds.MEETING`) and `budget.byKind`
- `/debug/status` also shows `relay` (served, misses, accepted, rejected and duplicate uploads, inbox entries, tickets)
- the request log is one JSON line per event on stdout (`src/logger.ts`), Docker rotates it

## Device relay

myTT blocks a shared server IP quickly (quota per IP, captcha on `/verify`). With the relay a cache miss is
fetched by the **phone** (its own IP, its own quota) instead of the server. The backend stays the only place
that knows URLs, parses, validates and caches. No route, service or `mytt/` function knows about the relay:
the swap happens in `upstream/fetch.ts` (`fetchUpstreamText` calls `tryRelay` before the queue).

```
App  --GET /api/... (x-tt-relay: 1)-->  Backend
     <-- 409 RELAY_REQUIRED { relay: { requests } }      (no old value)
     <-- 200 { data (stale), meta, relay: { requests } } (old value exists)
App  --fetch(request.url)-->  myTT          (credentials omitted, no cookie)
App  --POST /api/relay { responses }-->  Backend (inbox, 2 min)
App  --GET /api/... (x-tt-relay: 1)-->  Backend: the load runs again and reads the answer from the inbox,
                                        then zod + `sources/validate.ts` + cache as always -> 200
```

- **Opt in per request** with the header `x-tt-relay: 1` (`RELAY_ENABLED`, default on). Old app versions send no
  header and behave as before. `RELAY_ENABLED=false` restores the old behaviour at once.
- **Server stays the fallback.** If the phone is throttled itself or the relay fails, the app asks again without
  the header and the server fetches with its own budget.
- **Multi-step loads** (club info = 2 requests, Andro ranking = several) work in several rounds: each round
  reports the next missing requests.
- `upstream/relay.ts` holds *tickets* (requests reported to one uploader) and the *inbox* (uploaded answers,
  `RELAY_INBOX_TTL_MS`, reading does not consume). The uploader is `user:<id>` or `ip:<ip>`.
- `RelayRequiredError` (`skipRetryDelay`) is neither an outage nor a reason for the HTML fallback. The cache
  serves the old value as `stale` without a `retryAt`, so the next try loads again at once.
  `readByPolicy` also turns a load that swallowed a missing answer into `RelayRequiredError`, so no incomplete
  value is cached, and loads with relay run without stale-while-revalidate.
- Relay answers skip the queue, budget and breakers (no server traffic). `meta.origin` is `relay`.
- Stays on the server: background work (`runInBackground`: Andro candidate search, canary).
- **Every request to `www.mytischtennis.de` counts against the quota** (measured, 2026-11-16), including the
  `/api/ttr/*` JSON endpoints, `?_data=` loaders and HTML pages. Only calls to this backend and the logo images
  (`ttde-portal.liga.nu`) are free.
- **Club logos** (`GET /api/clubs/logos`): without a relay context the missing heads are scheduled as background
  jobs as before. With a relay context no server job runs (jobs bypass the relay and cost the server IP 10 to 12
  requests for a new league). Instead the call reads at most `RELAY_LOGO_HEADS_PER_CALL` (default 3, `0` = off)
  missing heads in `refs` order through the relay. The order is stable, so after the upload the same first clubs
  are served from the inbox and no new misses appear. The app asks again for the rest after its own retry delay.
- **Maximum age** (`x-tt-max-age`, seconds): the home screen wants data that is at most 5 minutes old, while the
  cache keeps schedules for up to 12 hours. The header is read only inside the relay branch of the `onRequest`
  hook and clamped to at least `RELAY_MIN_MAX_AGE_MS` (default 5 minutes), so one entry is refetched at most that
  often across all users. `readByPolicy` passes it to `readThrough` (`maxAgeMs`) only if the request runs through
  the relay **and** the policy is `refreshable` (club schedule, club players, league table and schedule, team
  schedule and balances). Without a relay the header is ignored: the server IP never pays for it. A too old
  entry is reloaded at once (no stale-while-revalidate in relay mode); if the phone's answer is not in the inbox
  yet, the old value comes back as `stale` together with `relay.requests`.

### Security rules

- Uploads are accepted only for requests the backend reported to **this uploader** in the last 2 minutes (ticket).
  There is no free write access to the cache.
- Every answer runs through the same zod schemas and plausibility checks as a server answer.
- Rejected: status 429 or outside 200 to 599, bodies over `RELAY_MAX_BODY_BYTES`, a `finalUrl` on another origin
  or on `/verify`. Uploads are limited per uploader (`RELAY_UPLOADS_PER_30MIN`) and logged as `mytt_relay_upload`.
- Residual risk: a manipulated client can upload fake but well-formed data for a request reported to it.
  Mitigation: `RELAY_REQUIRE_AUTH=true` limits uploads to logged-in users, and `meta.origin: "relay"` makes the
  origin visible. The captcha is never solved, no browser fingerprint is faked.

## Meeting routes

- `GET /api/meetings/:meetingId/live` is the full match report (about 25 KB), `GET /api/meetings/:meetingId/score`
  the slim score (under 3 KB: teams, score, one entry per game with sets, winner and last names). Both use the same
  cache entry (`getMeeting`), so the score costs no extra myTT request and works with the relay the same way.
  `toMeetingScore` lives in `services/meeting.ts`. `meta.fetchedAt` and `meta.cacheTtlMs` are in the response: the app
  plans its next poll with them. For a live match without relay `cacheTtlMs` is the 3 minutes of `serverFresh`.
- Both send a weak `ETag` over `data` (not `meta`), so it only changes when the score changes. A matching
  `If-None-Match` gives 304 without a body, with `x-tt-source`, `x-tt-fetched-at` and `x-tt-cache-ttl-ms` headers for
  planning. A response with open relay requests (`relay.requests` or 409) is never answered with 304.
- `@fastify/compress` compresses responses over 1 KB with gzip or deflate (no Brotli, React Native's OkHttp only unpacks gzip for sure).
- `test/liveLoad.test.ts` simulates 30 minutes of live polling with a mocked clock and a fake myTT: relay clients
  cost the server nothing, 5 live matches without relay stay at 30 fetches, other kinds keep loading.
- Matches someone follows live (notification, Now Bar) or has open in the app are not polled through the server at
  all: the phone fetches `/api/meeting/:id/live` from myTT itself (`src/api/myttLive.ts` in the app, own IP and quota).
  Polling a live match every few seconds from the server IP got it challenged (`/verify`) on 2026-12-04.
- A load over the device relay ignores the `retryAt` pause of a stale entry (`ignoreRetryAt` in `readThrough`): that
  pause comes from a failed server load (challenge, breaker, budget) and must not keep the phones from loading.
