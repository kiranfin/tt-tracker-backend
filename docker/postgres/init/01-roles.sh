#!/bin/sh
# Läuft einmalig beim ersten Start des Postgres Containers (nur bei leerem Volume, siehe README).
# Legt die Rollen, die Datenbank und das Schema an. Die Tabellen legt der Dienst `migrate` an.
#
#   postgres   Superuser, nur für dieses Skript und die Wartung per `docker compose exec db psql`
#   ttr_owner  besitzt Datenbank und Schema, nur für `migrate` (und später `backup`)
#   ttr_app    nur SELECT, INSERT, UPDATE, DELETE, kein CREATE: das Backend läuft damit
set -eu

: "${DB_OWNER_PASSWORD:?DB_OWNER_PASSWORD fehlt}"
: "${DB_APP_PASSWORD:?DB_APP_PASSWORD fehlt}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -v owner_pw="$DB_OWNER_PASSWORD" -v app_pw="$DB_APP_PASSWORD" <<'SQL'
CREATE ROLE ttr_owner LOGIN PASSWORD :'owner_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE ttr_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 30;

CREATE DATABASE ttr OWNER ttr_owner;
REVOKE ALL ON DATABASE ttr FROM PUBLIC;
GRANT CONNECT ON DATABASE ttr TO ttr_app;

\connect ttr

REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA ttr AUTHORIZATION ttr_owner;
GRANT USAGE ON SCHEMA ttr TO ttr_app;

-- Tabellen und Sequenzen, die ttr_owner künftig im Schema anlegt, darf ttr_app nur lesen und ändern.
ALTER DEFAULT PRIVILEGES FOR ROLE ttr_owner IN SCHEMA ttr
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ttr_app;
ALTER DEFAULT PRIVILEGES FOR ROLE ttr_owner IN SCHEMA ttr
    GRANT USAGE, SELECT ON SEQUENCES TO ttr_app;
SQL
