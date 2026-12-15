# tt-tracker-backend (API / defensive proxy)

Node.js + Fastify server between the TT Tracker mobile app (`kiranfin/TTRTracker`) and the
**unofficial** myTischtennis endpoints. It is a **defensive proxy**: as few upstream requests
as possible, short-lived caching with stale fallback, rate limiting, consistent error
handling, and keeping myTischtennis cookies/sessions off the client.

**Do not** turn this into an aggressive crawler or a permanent mirror of myTischtennis
data; respect the caching / rate-limit design when adding features.

Architecture (layers, data policies, upstream protection, device relay): `ARCHITECTURE.md`.
Read it before changing data flow. Server setup and operations: `README.md`.

## Stack and commands

- Stack: Fastify 5 (+ `@fastify/cors`, `@fastify/compress`), TypeScript (ESM, `NodeNext`, `strict`), Zod, dotenv, cheerio (HTML
  fallback), nodemailer, Kysely + `pg` (Postgres 17). State: everything durable lives in Postgres (accounts, reset
  tokens, grants, snapshots, meeting reports, opponent ratings, the persisted cache, canary pages); in-memory maps
  for the live cache. Tests run against PGlite.
- Install: `npm install`
- Run (dev, hot reload): `npm run dev`
- Build: `npm run build` (tsc -> `dist/`); start: `npm run start`
- Typecheck: `npx tsc --noEmit`
- Lint: `npm run lint` (ESLint 9 flat config in `eslint.config.js`, `typescript-eslint` type-aware rules for
  `src/`, plain recommended for `test/`). Formatter: none
- Tests: `npm test` (Node test runner via tsx, `test/*.test.ts`, setup in `test/setup.ts`)
- Schema: `npm run migrate` applies the migrations in `src/db/migrations/` (role `ttr_owner`); in Docker the
  `migrate` service does it before the backend starts

Server listens on `127.0.0.1:${PORT}` (default 4001). `.js` import specifiers in `.ts` files
are **required** (NodeNext ESM); keep them. In production it runs in Docker (`Dockerfile` +
`docker-compose.yml`, see README): the container binds `0.0.0.0`, the host publishes it on
`127.0.0.1:${PORT}`. The backend container has no volumes and a read only file system, the data lives in the
`db` container (named volume `pgdata`), logs go to stdout. Keep `CMD ["node", ...]` (not npm) so SIGTERM
reaches the server and the cache is flushed to Postgres on `docker compose down`.

## Layout

Fixed layer direction, enforced by `test/architecture.test.ts`:
`routes -> services -> cache | (mytt -> upstream)`.

- `src/server.ts`: bootstrap, hooks, route registration, `/health`, `/debug/status`.
- `src/routes/*Routes.ts`: HTTP only (validate input, call a service, send `{ data, meta }`).
  Register new route groups in `server.ts`.
- `src/services/`: one module per area; builds cache keys, reads through the cache with a policy.
- `src/policies.ts` (DataKind -> freshness, stale limit, priority), `src/cacheKeys.ts`.
- `src/cache/`: `ResilientCache` (in-flight dedupe, stale fallback, persistence).
- `src/mytt/`: fetch, parse, validate with Zod. No cache, no session handling.
- `src/sources/`: fallbacks (`fetchWithFallback`, `html/` page parsing), plausibility checks.
- `src/upstream/`: **the only way to myTischtennis** (queue, rate window, circuit breakers,
  challenge detection, device relay). Never call `fetch` to myTischtennis anywhere else.
- `src/db/`: Postgres access (Kysely client, schema types, migrations, migrator, status, error mapping) and the
  one-time `importLegacy.ts` for the old file storage. `src/` must not import `fs` or `node:sqlite` anywhere else
  (`test/architecture.test.ts`).
- `src/store/`: Postgres stores (finished match reports, opponent ratings, snapshots, grants).
- `src/schemas.ts` (barrel) + `src/schemas/`: Zod schemas + inferred types per domain (player, club, league, team,
  meeting, event).
- Auth: `authToken.ts` (HMAC tokens), `authStore.ts` (accounts), `passwordResetStore.ts`, `appUser.ts`,
  `authRequest.ts`.
- Grants: `services/grants.ts` (sharing the own TTR snapshot with other users via scopes `ttr:read`,
  `ttr_history:read`). The server holds no myTischtennis cookies any more; the old cookie routes answer 410.
- `src/utils/errors.ts`: `handleApiError` maps typed errors to HTTP + the error envelope.

Device relay: the app may fetch cache misses itself, but the backend alone builds the URLs,
parses, validates and caches (`upstream/relay.ts`). Never trust an upload without a ticket,
never relay requests with a cookie.

## Environment

Copy `.env.example` to `.env`; it documents every variable. Key ones: `PORT`, `HOST`,
`DATABASE_URL` (required, role `ttr_app`), `DB_POOL_MAX`, `MYTT_UPSTREAM_ENABLED`, the `MYTT_*`
budget/throttle values, `RELAY_*`, `TTTRACKER_API_KEY` (guards `/debug/status` and `/api/admin/*` via
`x-api-key`), `TTTRACKER_AUTH_SECRET` (**min 32 chars**), SMTP settings,
`TTTRACKER_DEV_USER_HEADER_ENABLED` (dev-only `x-tt-user-id` fake login).

Secrets stay server-side. The database holds accounts (password hashes), grants and snapshots, and the
backups in the `pgbackups` volume contain the same: treat both as sensitive, never commit or log them.

## Error contract

Every error response is `{ error: { code, message, details? } }`. Known codes include
`INVALID_INPUT`, `INVALID_TOKEN`, `APP_USER_REQUIRED`, `APP_UPDATE_REQUIRED` (410, retired routes),
`ACCOUNT_STORE_UNAVAILABLE` (503), `RATE_LIMITED` (with `Retry-After`),
`UPSTREAM_DISABLED`, `UPSTREAM_ERROR`, `INTERNAL_ERROR`. Messages are German (user-facing).
Throw the typed errors and let `handleApiError` map them. The app depends on these codes:
changing one is a breaking change for `kiranfin/TTRTracker`.

## Language

- All planning, plans, markdown files, code comments, documentation, commit messages and
  identifiers are in English, unless the user explicitly asks otherwise. Older code still
  has German comments: rewrite them in English when you touch that code.
- User-facing API error messages and e-mails are German (product content).
- Conversation with the user follows the user's language.

## Commit messages

The user always commits themselves. Never run `git commit`, `git push`, `git tag` or stage
changes. At the end of every answer that changes code, provide a pasteable commit message in
a code block:

    Short imperative title (about 50 chars, no period)

    - 1 to 3 short bullets: what changed and why
    - English only, no em dashes

Also state the proposed tag (`vX.Y.Z`) when the version changed, so the user can tag after
committing.

## Versioning

Semantic versioning `MAJOR.MINOR.PATCH`, independent of the app. The backend is still in
development and stays **below 1.0.0** (`0.MINOR.PATCH`); `1.0.0` is the user's decision alone.
Version lives in `package.json` `version` and `package-lock.json` (top-level `version` and
`packages[""].version`). Use `npm version <x.y.z> --no-git-tag-version`. Git tags may lag
behind; `package.json` + `CHANGELOG.md` are the source of truth.

A version belongs to a unit of work (a feature, a fix, a polish pass), not to a commit.
`CHANGELOG.md` records which work each version covers. Each time you write a commit message:
1. Read the latest `CHANGELOG.md` entry and decide: does the current change still belong to
   the work that version already covers (same feature, follow-up fix, more of the same
   task)? Then do not bump; add a bullet to that entry if it adds something notable.
2. Is it new work that is not covered yet? Then bump:
   - PATCH (0.3.1 -> 0.3.2): bug fixes, small improvements. Do it yourself.
   - MINOR (0.3.x -> 0.4.0): a new feature, endpoint group, data source or larger change.
     Ask first ("This is a new feature. Bump to 0.4.0?"); if the user says no, bump PATCH.
   - MAJOR / 1.0.0: only when the user asks.
   Add a new `CHANGELOG.md` entry for the new version.
3. No bump for changes that do not ship (docs only, tests only, CI, tooling).

Mention the result in the answer ("Version: 0.3.2 (new)" or "Version: 0.3.1 (unchanged, same work)").

## Code rules

- **Clean code**: clear names, single responsibility, small units. Guideline: files under
  ~300 lines, functions under ~40 lines. Split before they grow, not after. A split
  keeps the old path as a barrel file next to a folder of the same name (`mytt/leagueDiscovery.ts` +
  `mytt/leagueDiscovery/`), because NodeNext does not resolve folder imports. Callers do not change.
  Still above ~300 lines on purpose (one cohesive unit with shared module state or a single class):
  `cache/resilientCache.ts`, `upstream/rateLimiter.ts`, `upstream/relay.ts`, and the test files.
- **No dead code**: no unused files, exports, imports, variables, dependencies, feature flags
  or commented-out code. When you replace something, delete the old version.
- **Types**: TypeScript `strict`, no `any`, no non-null assertions without reason. Validate
  every external input (myTischtennis, relay uploads, request bodies) with Zod.
  `npx tsc --noEmit` must pass with zero errors.
- **Documentation in English**: exported functions and modules get a short doc comment.
  Comments explain why, not what. Keep `ARCHITECTURE.md`, `README.md` and this file current.
- **Tests**: unit tests for services, policies, parsers and stores. Every bug fix gets a
  regression test. New features ship with tests. Tests must not depend on the real clock:
  pass `now` explicitly or use one fixed time source per test.
- **Efficiency**: protect the upstream budget first. Reuse the cache and policies; no new
  upstream calls without a policy entry and a priority.
- **Errors**: no silent catches. Use the typed errors and `handleApiError`; log the technical
  detail, return a human (German) message.
- **No magic values**: constants (`constants.ts`, `policies.ts`, config) instead of literals.
- **Dependencies**: prefer the platform and existing dependencies; ask before adding a new one.
- **Security**: no secrets in code or logs; least privilege; never log cookies or tokens.
- **Consistency**: follow existing patterns; if a pattern is bad, fix it everywhere or not at all.

## Definition of done

Before handing work back: `npx tsc --noEmit`, `npm run lint` and `npm test` pass (report the results), no
dead code left, `ARCHITECTURE.md` / README / AGENTS.md updated if behavior or conventions
changed, version bumped per the rules above, commit message provided.
