import type { ColumnType, Generated } from "kysely";

// Zeitpunkte sind timestamptz. pg liefert Date, geschrieben werden Date oder ISO Strings.
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type TimestampDefault = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

// jsonb: pg liefert das geparste Objekt, geschrieben wird ein JSON String (JSON.stringify).
type Json = ColumnType<unknown, string, string>;
type NullableJson = ColumnType<unknown, string | null | undefined, string | null>;

export type UsersTable = {
    id: string;
    username: string;
    email: string | null;
    email_normalized: string | null;
    password_hash: string;
    salt: string;
    created_at: TimestampDefault;
    updated_at: TimestampDefault;
};

export type PasswordResetsTable = {
    id: string;
    user_id: string;
    token_hash: string;
    created_at: TimestampDefault;
    expires_at: Timestamp;
    used_at: NullableTimestamp;
};

export type MyttGrantsTable = {
    id: string;
    owner_user_id: string;
    grantee_user_id: string;
    scopes: ColumnType<string[], string[], string[]>;
    expires_at: NullableTimestamp;
    created_at: TimestampDefault;
    revoked_at: NullableTimestamp;
};

export type MyttSnapshotsTable = {
    user_id: string;
    nuid: string;
    ttr: NullableJson;
    ttr_fetched_at: NullableTimestamp;
    history: NullableJson;
    history_fetched_at: NullableTimestamp;
    last_upload_at: Timestamp;
};

export type MeetingsTable = {
    meeting_id: string;
    data: Json;
    fetched_at: Timestamp;
};

export type OpponentRatingsTable = {
    meeting_id: string;
    person_id: string;
    ttr: number;
    rated_at: Timestamp;
};

export type CacheEntriesTable = {
    key: string;
    entry: Json;
};

export type CanarySnapshotsTable = {
    // bigserial: pg liefert int8 als String.
    id: Generated<string>;
    probe: string;
    created_at: TimestampDefault;
    html: string;
};

/** Alle Tabellen im Schema `ttr` (der Schema Name wird vom Client per WithSchemaPlugin ergänzt). */
export type Database = {
    users: UsersTable;
    password_resets: PasswordResetsTable;
    mytt_grants: MyttGrantsTable;
    mytt_snapshots: MyttSnapshotsTable;
    meetings: MeetingsTable;
    opponent_ratings: OpponentRatingsTable;
    cache_entries: CacheEntriesTable;
    canary_snapshots: CanarySnapshotsTable;
};

export const DB_SCHEMA = "ttr";

export const TABLE_NAMES = [
    "users",
    "password_resets",
    "mytt_grants",
    "mytt_snapshots",
    "meetings",
    "opponent_ratings",
    "cache_entries",
    "canary_snapshots"
] as const satisfies ReadonlyArray<keyof Database>;
