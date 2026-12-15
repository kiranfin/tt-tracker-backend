# TT Tracker Backend

This repository contains the backend for the **TTR Tracker** app.

The backend acts as a small Node.js/Fastify server between the mobile app and the unofficial myTischtennis data endpoints. It serves as a defensive proxy to ensure that the app does not directly communicate with myTischtennis.

### ⚠️ Disclaimer ⚠️

This repository was developed quickly and is still a work in progress. It is not finished and may contain errors, bugs, incomplete features, or unstable behavior.

Use it at your own risk. Contributions, feedback, and improvements are welcome.

## Table of Contents
- [Responsibilities](#responsibilities)
- [Requirements](#requirements)
- [Installation on a Server](#installation-on-a-server)
- [Running the Backend with Docker](#running-the-backend-with-docker)
- [Updating the Backend](#updating-the-backend)
- [Moving from the Old File Storage to Postgres](#moving-from-the-old-file-storage-to-postgres)
- [Backup and Restore](#backup-and-restore)
- [Switching from Forever to Docker](#switching-from-forever-to-docker)
- [Local Development](#local-development)
- [Operations](#operations)

---

## Responsibilities 📋

The backend is responsible for:

- Handling requests from the frontend app
- Forwarding selected requests to myTischtennis
- Caching public data and refreshing it by match schedule, in the background (stale-while-revalidate)
- Staying within a rolling request budget (`MYTT_BUDGET_PER_30MIN`) and pausing when myTischtennis blocks the server IP
- Letting the app fetch cache misses from myTischtennis itself (**device relay**, `x-tt-relay: 1`, `POST /api/relay`), so the server IP sends almost no requests; the backend still builds the URLs, parses, validates and caches
- Falling back to the myTischtennis website for some data (league table, schedules, match report) when the JSON API is down
- Handling API errors in a controlled way, so the app can show the last known data with its age
- Storing snapshots that users share with other app users (the phone fetches personal data, not the server)
- Keeping sensitive backend configuration outside of the mobile app
- Avoiding systematic crawling or permanent mirroring of myTischtennis data

How it is built, which rules the cache follows and how to add a new kind of data is described in [ARCHITECTURE.md](ARCHITECTURE.md).

The matching frontend app can be found here:  
[TTRTracker App](https://github.com/kiranfin/TTRTracker)

---

## Requirements ⚙️

On the server you need:

- **Docker** with the **Compose plugin** (`docker compose`)
- **Git**

You can check this with:

```bash
docker --version
docker compose version
git --version
```

Node.js and npm are only needed for local development.

---

## Installation on a Server 🚀

1. Clone the repository and go into the project folder:
   ```bash
   git clone https://github.com/kiranfin/tt-tracker-backend.git
   cd tt-tracker-backend
   ```

2. Copy the `.env.example` file to `.env` and fill in the secrets (keep `TTTRACKER_DEV_USER_HEADER_ENABLED=false`):
   ```bash
   cp .env.example .env
   ```

3. Create the database passwords. This adds `POSTGRES_PASSWORD`, `DB_OWNER_PASSWORD` and `DB_APP_PASSWORD` to `.env`, never overwrites an existing value and sets `chmod 600` on Linux:
   ```bash
   node scripts/setup-env.mjs
   ```

4. Build and start everything:
   ```bash
   docker compose up -d --build
   ```

There are no data folders to create and no permissions to fix. Postgres keeps its data in the named volume `pgdata`, which Docker manages itself.

The backend is published on `127.0.0.1:${PORT}` of the host (default 4001), so it stays behind the reverse proxy. `HOST` from `.env` is ignored inside the container.

**The init script (`docker/postgres/init/01-roles.sh`) only runs when the `pgdata` volume is empty.** Changing a password in `.env` later does not change it in the database. To start over, run `docker compose down -v` (this deletes all data in Postgres and the backups).

### What runs

| Service | Purpose | Role | Network |
| --- | --- | --- | --- |
| `db` | Postgres 17, no published port | `postgres` (init only) | `db_net` |
| `migrate` | applies the schema migrations, then exits | `ttr_owner` | `db_net` |
| `backend` | the API, read only file system, no volumes | `ttr_app` (SELECT, INSERT, UPDATE, DELETE, no CREATE) | `default`, `db_net` |
| `backup` | daily `pg_dump` into the volume `pgbackups` | `ttr_owner` | `db_net` |
| `import` | one-time import of the old files (profile `import`) | `ttr_app` | `db_net` |

`db_net` is an internal network without a way out, so the database is not reachable from outside. Check the state with `GET /debug/status` (`db.ok`, `db.migration`, row counts).

---

## Running the Backend with Docker 🐳

```bash
docker compose up -d --build   # build and start (or apply code changes)
docker compose ps              # status incl. health check (GET /health)
docker compose logs -f backend # follow the server log (one JSON line per event)
docker compose restart backend # restart, e.g. after editing .env
docker compose down            # stop (the cache is saved to Postgres first, the data stays)
```

The containers restart automatically after a crash or a server reboot (`restart: unless-stopped`). The log goes to stdout only, Docker rotates it (10 MB, 3 files per container).

---

## Updating the Backend 🔄

```bash
git pull
docker compose up -d --build
```

The image builds `dist/` from the current source, so a `git pull` can never leave an old build running. The `migrate` service runs first and applies new schema migrations before the backend starts. Remove old images now and then with `docker image prune`.

---

## Moving from the Old File Storage to Postgres 📦

Older versions kept accounts, reset tokens, grants, snapshots, meeting reports and the cache in `data/` (`users.json`, `password-resets.json`, `mytt-sessions.json`, `store.db`, `cache.json`) and the request log in `logs/`. Move them once. Until you do, the new backend starts with an empty database and nobody can log in.

1. Stop the old stack and keep a copy of the files:
   ```bash
   docker compose down
   tar czf ~/ttr-data-$(date +%F).tgz data logs
   ```

2. Get the new code and create the database passwords:
   ```bash
   git pull
   node scripts/setup-env.mjs
   ```

3. Start Postgres and create the tables:
   ```bash
   docker compose up -d db
   docker compose run --rm migrate
   ```

4. Try the import without writing anything, then run it for real:
   ```bash
   docker compose --profile import run --rm import --dry-run
   docker compose --profile import run --rm import
   ```
   The import prints the numbers per table (read, new, already there, skipped) and lists what it skipped, for example a grant whose account does not exist. It uses `ON CONFLICT DO NOTHING`, so running it twice changes nothing. Compare the numbers with your files. The old server side cookies are never imported.

5. Start everything and check it:
   ```bash
   docker compose up -d --build
   ```
   `GET /debug/status` must show `db.ok: true` and the row counts. Log in with the app and test a grant.

6. After about a week without problems, delete `data/` and `logs/` (they still hold the old encrypted cookies). Keep the tar archive until then.

**Rolling back:** check out the old commit and run `docker compose up -d --build`. `data/` is untouched. Accounts and grants created after the move exist only in Postgres.

---

## Backup and Restore 💾

The `backup` service writes `daily-YYYYMMDD.dump` (`pg_dump -Fc`) into the named volume `pgbackups` once a day and keeps 7 daily and 4 weekly (Sunday) dumps. This is the only place the stack keeps files. The dumps contain password hashes, so only the root user of the container can read them.

```bash
docker compose logs backup                      # last runs
docker compose exec backup ls -l /backups       # list the dumps
```

Copy a dump to the host (do this regularly, the volume lives on the same machine as the database):

```bash
docker compose exec -T backup cat /backups/daily-20261204.dump > daily-20261204.dump
```

**Check a dump** in a scratch database without touching the live data:

```bash
docker compose exec db createdb -U postgres ttr_check
docker compose exec -T backup cat /backups/daily-20261204.dump | docker compose exec -T db pg_restore -U postgres -d ttr_check --no-owner --no-acl
docker compose exec db psql -U postgres -d ttr_check -c "select count(*) from ttr.users"
docker compose exec db dropdb -U postgres ttr_check
```

**Restore** into the live database (replaces the tables of the schema `ttr`):

```bash
docker compose stop backend
docker compose exec backup pg_restore --clean --if-exists --no-owner -d ttr /backups/daily-20261204.dump
docker compose start backend
```

---

## Switching from Forever to Docker 🔁

Stop the old process with `forever stop tt-tracker-backend` (check with `forever list` that nothing is left), then follow "Installation on a Server" and, if the old process left files in `data/`, "Moving from the Old File Storage to Postgres". Once Docker runs fine, remove forever with `npm uninstall -g forever`.

---

## Local Development

For testing the app on a phone against your PC, run without Docker:

```bash
npm install
npm run dev
```

The backend needs Postgres. Start only the database with the dev override, which publishes it on `127.0.0.1:5432`, apply the migrations and set `DATABASE_URL` and `MIGRATION_DATABASE_URL` in `.env` (see `.env.example`):

```bash
node scripts/setup-env.mjs
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db
npm run migrate
```

The same override works for the whole stack (`docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build`). Never use it on the server: it publishes Postgres on the host.

Set `HOST=0.0.0.0` in `.env` so the backend is reachable in your Wi-Fi. This restarts automatically on file changes. A production build without Docker runs with `npm run start` (builds `dist/` first).

---

## Operations 🛠️

- **Status:** `GET /debug/status` with the header `x-api-key` (`TTTRACKER_API_KEY`). It shows the challenge state (`challenge`), the queue and breakers (`rateLimit`), the budget per data kind (`data`: entries, age, next refresh and requests of the last 30 minutes), background jobs, cache, db (status, migration, row counts), the device relay counters (`relay`) and the last canary report.
- **Device relay:** `RELAY_ENABLED=false` switches it off immediately. Check `relay.served` in `/debug/status` and `mytt_relay_served` / `mytt_relay_upload` in the request log. `RELAY_REQUIRE_AUTH=true` limits uploads to logged-in users. `RELAY_LOGO_HEADS_PER_CALL` (default `3`, `0` = off) caps how many club logos one `/api/clubs/logos` call fetches through the phone; `RELAY_MIN_MAX_AGE_MS` (default `300000`) is the shortest data age the app may request with `x-tt-max-age`, which only applies to relay requests. Every request to myTischtennis counts against the quota, including `/api/ttr/*`.
- **If myTischtennis blocks the server IP** (redirect to `/verify`, a captcha page): the backend pauses all requests for 6 hours, then sends a single probe and doubles the pause on every new challenge (up to 24 hours). The app keeps showing cached data. The captcha is never solved or bypassed; reduce traffic and contact myTischtennis. Test the behaviour locally with `MYTT_FORCE_CHALLENGE=true`.
- **Request log:** one JSON line per event on stdout (`docker compose logs`). Docker rotates it (10 MB, 3 files). Count upstream requests with `type: "mytt_upstream_request"`.
- **Canary pages:** when a probe fails, the fetched page is stored in the table `canary_snapshots` (last 30). The alert mail names the id; read it with `GET /api/admin/canary/snapshots/:id` and the header `x-api-key`.
- **After a deploy:** check that `docker compose ps` shows the container as `healthy` and that `docker compose logs` shows the new start.
