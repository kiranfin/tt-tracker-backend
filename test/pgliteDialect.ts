import type { PGlite } from "@electric-sql/pglite";
import {
    CompiledQuery,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    type DatabaseConnection,
    type Dialect,
    type Driver,
    type QueryResult
} from "kysely";

// Kleiner Kysely Dialekt für PGlite (Postgres im Arbeitsspeicher). Nur für Tests: eine Verbindung, Zugriffe laufen
// hintereinander. Bewusst eigener Code, weil die fertigen Dialekte an die Kysely Version gebunden sind.

class PGliteConnection implements DatabaseConnection {
    constructor(private readonly client: PGlite) {}

    async executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
        const result = await this.client.query<R>(compiledQuery.sql, [...compiledQuery.parameters]);

        return {
            rows: result.rows,
            numAffectedRows: result.affectedRows === undefined ? undefined : BigInt(result.affectedRows)
        };
    }

    async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
        throw new Error("PGlite Dialekt: streamQuery wird nicht unterstützt");
    }
}

class PGliteDriver implements Driver {
    private readonly connection: PGliteConnection;
    private queue: Promise<void> = Promise.resolve();
    private releaseCurrent: (() => void) | null = null;

    constructor(private readonly client: PGlite) {
        this.connection = new PGliteConnection(client);
    }

    async init() {
        await this.client.waitReady;
    }

    async acquireConnection() {
        // Eine Verbindung: wer sie holt, wartet, bis die vorherige freigegeben ist.
        const previous = this.queue;
        let release!: () => void;

        this.queue = new Promise<void>((resolve) => {
            release = resolve;
        });

        await previous;
        this.releaseCurrent = release;

        return this.connection;
    }

    async beginTransaction(connection: DatabaseConnection) {
        await connection.executeQuery(CompiledQuery.raw("begin"));
    }

    async commitTransaction(connection: DatabaseConnection) {
        await connection.executeQuery(CompiledQuery.raw("commit"));
    }

    async rollbackTransaction(connection: DatabaseConnection) {
        await connection.executeQuery(CompiledQuery.raw("rollback"));
    }

    async releaseConnection() {
        const release = this.releaseCurrent;

        this.releaseCurrent = null;
        release?.();
    }

    async destroy() {
        await this.client.close();
    }
}

export function createPGliteDialect(client: PGlite): Dialect {
    return {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new PGliteDriver(client),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler()
    };
}
