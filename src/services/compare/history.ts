import { parseTimestamp, firstString, asRecord, firstNumber, roundNumber } from "./values.js";

export function sortEventsOldestFirst(events: unknown[]) {
    return events
        .map((event, index) => ({
            event,
            index,
            timestamp: parseTimestamp(firstString(asRecord(event), ["event_date_time"]))
        }))
        .sort((left, right) => {
            if (left.timestamp === null || right.timestamp === null) {
                return left.index - right.index;
            }

            return left.timestamp - right.timestamp;
        })
        .map((item) => item.event);
}

type HistoryPoint = {
    index: number;
    date: string | null;
    timestamp: number | null;
    ttr: number;
    label: string | null;
};

export function normalizeHistoryPoints(events: unknown[]): HistoryPoint[] {
    const points = events
        .map((event, index): HistoryPoint | null => {
            const record = asRecord(event);

            // myTischtennis liefert pro Event ttr_after und event_date_time
            const ttr = firstNumber(record, [
                "ttr_after",
                "ttr",
                "qttr",
                "value",
                "rating",
                "new_ttr",
                "ttr_new",
                "player_ttr",
                "fedRank"
            ]);

            if (ttr === null) {
                return null;
            }

            const date = firstString(record, [
                "event_date_time",
                "date",
                "datum",
                "event_date",
                "ttr_date",
                "created_at",
                "createdAt"
            ]);

            return {
                index,
                date,
                timestamp: parseTimestamp(date),
                ttr,
                label: firstString(record, [
                    "event",
                    "event_name",
                    "name",
                    "description",
                    "type"
                ])
            };
        })
        .filter((point): point is HistoryPoint => point !== null);

    const hasUsableDates = points.some((point) => point.timestamp !== null);

    if (!hasUsableDates) {
        return points;
    }

    return [...points].sort((left, right) => {
        if (left.timestamp === null && right.timestamp === null) {
            return left.index - right.index;
        }

        if (left.timestamp === null) return 1;
        if (right.timestamp === null) return -1;

        return left.timestamp - right.timestamp;
    });
}

export function buildHistoryStats(points: HistoryPoint[]) {
    if (points.length === 0) {
        return {
            eventCount: 0,
            firstTtr: null,
            latestTtr: null,
            minTtr: null,
            maxTtr: null,
            averageTtr: null,
            totalChange: null,
            lastChange: null,
            recentChange5: null,
            recentChange10: null,
            averageChangePerEvent: null,
            volatility: null,
            trend: "unknown" as const
        };
    }

    const values = points.map((point) => point.ttr);
    const firstTtr = values[0] ?? null;
    const latestTtr = values.at(-1) ?? null;

    const changes = values
        .slice(1)
        .map((value, index) => value - values[index]);

    const totalChange =
        firstTtr === null || latestTtr === null ? null : latestTtr - firstTtr;

    const averageChange =
        changes.length === 0
            ? null
            : changes.reduce((sum, value) => sum + value, 0) / changes.length;

    const volatility =
        changes.length === 0
            ? null
            : changes.reduce((sum, value) => sum + Math.abs(value), 0) /
            changes.length;

    const recentChange = (count: number) => {
        if (values.length < 2) return null;

        const recentValues = values.slice(-count);
        const first = recentValues[0];
        const latest = recentValues.at(-1);

        if (first === undefined || latest === undefined) {
            return null;
        }

        return latest - first;
    };

    let trend: "rising" | "falling" | "stable" | "unknown" = "unknown";

    if (totalChange !== null) {
        if (totalChange > 0) trend = "rising";
        else if (totalChange < 0) trend = "falling";
        else trend = "stable";
    }

    return {
        eventCount: points.length,
        firstTtr,
        latestTtr,
        minTtr: Math.min(...values),
        maxTtr: Math.max(...values),
        averageTtr: roundNumber(
            values.reduce((sum, value) => sum + value, 0) / values.length,
            1
        ),
        totalChange,
        lastChange: changes.at(-1) ?? null,
        recentChange5: recentChange(5),
        recentChange10: recentChange(10),
        averageChangePerEvent: roundNumber(averageChange, 2),
        volatility: roundNumber(volatility, 2),
        trend
    };
}
