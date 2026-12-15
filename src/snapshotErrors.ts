/** The owner uploads at most once per hour (except after a new grant). */
export class SnapshotThrottledError extends Error {
    constructor(readonly retryAfterMs: number) {
        super("Snapshot upload limit reached");
        this.name = "SnapshotThrottledError";
    }
}

/** There is no live grant: a snapshot would have no recipient and is not stored. */
export class SnapshotNotSharingError extends Error {
    constructor() {
        super("No active grant, nothing to share");
        this.name = "SnapshotNotSharingError";
    }
}

/** The snapshot belongs to a different player ID than the one stored for the user. */
export class SnapshotPlayerMismatchError extends Error {
    constructor(readonly registeredNuid: string) {
        super("Snapshot belongs to a different player than the registered one");
        this.name = "SnapshotPlayerMismatchError";
    }
}

export class SnapshotInvalidError extends Error {
    constructor(readonly reason: string) {
        super(`Invalid snapshot: ${reason}`);
        this.name = "SnapshotInvalidError";
    }
}

export class SnapshotTooLargeError extends Error {
    constructor() {
        super("Snapshot is too large");
        this.name = "SnapshotTooLargeError";
    }
}

/** Nobody shares this player with the requesting user (or he does not exist). */
export class SharedPlayerNotFoundError extends Error {
    constructor() {
        super("No shared snapshot for this player");
        this.name = "SharedPlayerNotFoundError";
    }
}
