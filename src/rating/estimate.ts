import { ratingChange } from "./formula.js";
import type { PlayerSingle } from "./playerMatches.js";

export type RatedSingle = PlayerSingle & {
    /** Current public value of the opponent, not the one at the time of the match. */
    opponentTtr: number;
};

export type EstimatedEvent = {
    meetingId: string;
    date: string | null;
    teamHome: string | null;
    teamGuest: string | null;
    won: boolean;
    setsOwn: number;
    setsOther: number;
    opponentName: string;
    opponentTtr: number;
    ttrBefore: number;
    ttrAfter: number;
    delta: number;
};

export type EstimateTimeline = {
    /** State after the last single. */
    current: number;
    /** true if matches after the state of the public list were added on top. */
    adjustedForward: boolean;
    /** Oldest single first. */
    events: EstimatedEvent[];
};

function toTimestamp(date: string | null) {
    const timestamp = date ? Date.parse(date) : Number.NaN;

    return Number.isFinite(timestamp) ? timestamp : null;
}

function toEvent(single: RatedSingle, ttrBefore: number, ttrAfter: number): EstimatedEvent {
    return {
        meetingId: single.meetingId,
        date: single.date,
        teamHome: single.teamHome,
        teamGuest: single.teamGuest,
        won: single.won,
        setsOwn: single.setsOwn,
        setsOther: single.setsOther,
        opponentName: single.opponent.name,
        opponentTtr: single.opponentTtr,
        ttrBefore,
        ttrAfter,
        delta: ttrAfter - ttrBefore
    };
}

/**
 * Timeline from the public value. Matches up to `publicAsOf` are already in the public value and are
 * subtracted from it backwards. Matches after that are not included yet and are added forwards.
 */
export function buildTimeline(params: {
    publicValue: number;
    publicAsOf: number;
    singles: RatedSingle[];
    k?: number;
}): EstimateTimeline {
    const sorted = params.singles
        .map((single, index) => ({ single, index, timestamp: toTimestamp(single.date) }))
        .filter((item): item is typeof item & { timestamp: number } => item.timestamp !== null)
        .sort((left, right) => left.timestamp - right.timestamp || left.index - right.index)
        .map((item) => ({ single: item.single, timestamp: item.timestamp }));

    const included = sorted.filter((item) => item.timestamp <= params.publicAsOf);
    const pending = sorted.filter((item) => item.timestamp > params.publicAsOf);

    // Backwards: choose the value before the match so that value plus change gives the known value
    // afterwards.
    const past: EstimatedEvent[] = [];
    let after = params.publicValue;

    for (let index = included.length - 1; index >= 0; index -= 1) {
        const { single } = included[index];

        let before = after;

        // The change depends on the value before, so a few passes until it is stable.
        for (let pass = 0; pass < 3; pass += 1) {
            const delta = ratingChange({
                own: before,
                opponent: single.opponentTtr,
                won: single.won,
                k: params.k
            });

            before = after - delta;
        }

        past.unshift(toEvent(single, before, after));
        after = before;
    }

    // Forwards: matches the public value does not know yet.
    const future: EstimatedEvent[] = [];
    let running = params.publicValue;

    for (const { single } of pending) {
        const delta = ratingChange({
            own: running,
            opponent: single.opponentTtr,
            won: single.won,
            k: params.k
        });

        future.push(toEvent(single, running, running + delta));
        running += delta;
    }

    return {
        current: running,
        adjustedForward: future.length > 0,
        events: [...past, ...future]
    };
}
