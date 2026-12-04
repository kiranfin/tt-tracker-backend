import { sql, type Kysely } from "kysely";

// Schema `ttr`: das legt das Init Skript des Postgres Containers an (docker/postgres/init/01-roles.sh).
// Die Migration läuft mit der Owner Rolle, die App Rolle bekommt nur DML (Default Privileges im Init Skript).

const UP = [
    `CREATE TABLE ttr.users (
        id text PRIMARY KEY,
        username text NOT NULL,
        email text,
        email_normalized text,
        password_hash text NOT NULL,
        salt text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT users_username_key UNIQUE (username),
        CONSTRAINT users_email_normalized_key UNIQUE (email_normalized),
        CONSTRAINT users_username_format CHECK (username ~ '^[a-z0-9._-]{2,32}$')
    )`,

    `CREATE TABLE ttr.password_resets (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES ttr.users (id) ON DELETE CASCADE,
        token_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        used_at timestamptz,
        CONSTRAINT password_resets_token_hash_key UNIQUE (token_hash)
    )`,
    `CREATE INDEX password_resets_user_id_idx ON ttr.password_resets (user_id)`,
    `CREATE INDEX password_resets_expires_at_idx ON ttr.password_resets (expires_at)`,

    `CREATE TABLE ttr.mytt_grants (
        id text PRIMARY KEY,
        owner_user_id text NOT NULL REFERENCES ttr.users (id) ON DELETE CASCADE,
        grantee_user_id text NOT NULL REFERENCES ttr.users (id) ON DELETE CASCADE,
        scopes text[] NOT NULL,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz,
        CONSTRAINT mytt_grants_scopes_valid CHECK (
            cardinality(scopes) > 0 AND scopes <@ ARRAY['ttr:read', 'ttr_history:read']::text[]
        ),
        CONSTRAINT mytt_grants_not_self CHECK (owner_user_id <> grantee_user_id)
    )`,
    `CREATE INDEX mytt_grants_owner_idx ON ttr.mytt_grants (owner_user_id)`,
    `CREATE INDEX mytt_grants_grantee_idx ON ttr.mytt_grants (grantee_user_id)`,

    `CREATE TABLE ttr.mytt_snapshots (
        user_id text PRIMARY KEY REFERENCES ttr.users (id) ON DELETE CASCADE,
        nuid text NOT NULL,
        ttr jsonb,
        ttr_fetched_at timestamptz,
        history jsonb,
        history_fetched_at timestamptz,
        last_upload_at timestamptz NOT NULL
    )`,
    `CREATE INDEX mytt_snapshots_nuid_idx ON ttr.mytt_snapshots (nuid)`,

    `CREATE TABLE ttr.meetings (
        meeting_id text PRIMARY KEY,
        data jsonb NOT NULL,
        fetched_at timestamptz NOT NULL
    )`,
    `CREATE INDEX meetings_fetched_at_idx ON ttr.meetings (fetched_at)`,

    `CREATE TABLE ttr.opponent_ratings (
        meeting_id text NOT NULL,
        person_id text NOT NULL,
        ttr integer NOT NULL,
        rated_at timestamptz NOT NULL,
        PRIMARY KEY (meeting_id, person_id)
    )`,
    `CREATE INDEX opponent_ratings_rated_at_idx ON ttr.opponent_ratings (rated_at)`,

    `CREATE TABLE ttr.cache_entries (
        key text PRIMARY KEY,
        entry jsonb NOT NULL
    )`,

    `CREATE TABLE ttr.canary_snapshots (
        id bigserial PRIMARY KEY,
        probe text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        html text NOT NULL
    )`
];

const DOWN_TABLES = [
    "canary_snapshots",
    "cache_entries",
    "opponent_ratings",
    "meetings",
    "mytt_snapshots",
    "mytt_grants",
    "password_resets",
    "users"
];

// Jede Anweisung einzeln: PGlite führt über `query` nur eine Anweisung pro Aufruf aus.
export async function up(db: Kysely<unknown>): Promise<void> {
    for (const statement of UP) {
        await sql.raw(statement).execute(db);
    }
}

export async function down(db: Kysely<unknown>): Promise<void> {
    for (const table of DOWN_TABLES) {
        await sql.raw(`DROP TABLE IF EXISTS ttr.${table}`).execute(db);
    }
}
