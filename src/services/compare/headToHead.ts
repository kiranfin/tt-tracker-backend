import { asRecord, asNullableNumber, firstString, roundNumber } from "./values.js";

function parseScoreLikeResult(value: string | null) {
    if (!value) return null;

    const match = value.match(/(\d+)\s*[:.-]\s*(\d+)/);

    if (!match) return null;

    const left = Number(match[1]);
    const right = Number(match[2]);

    if (!Number.isFinite(left) || !Number.isFinite(right)) {
        return null;
    }

    return { left, right };
}

function getOwnOtherScoreFromHeadToHeadItem(item: unknown) {
    const record = asRecord(item);

    const setPoints = asRecord(record.set_points);
    const ownSetPoints = asNullableNumber(setPoints.own);
    const otherSetPoints = asNullableNumber(setPoints.other);

    if (ownSetPoints !== null && otherSetPoints !== null) {
        return {
            left: ownSetPoints,
            right: otherSetPoints
        };
    }

    const points = asRecord(record.points);
    const ownPoints = asNullableNumber(points.own);
    const otherPoints = asNullableNumber(points.other);

    if (ownPoints !== null && otherPoints !== null) {
        return {
            left: ownPoints,
            right: otherPoints
        };
    }

    const resultText = firstString(record, [
        "result",
        "ergebnis",
        "score",
        "match_result"
    ]);

    return parseScoreLikeResult(resultText);
}

export function buildHeadToHeadStats(items: unknown[]) {
    let parsed = 0;
    let leftWins = 0;
    let rightWins = 0;
    let draws = 0;

    for (const item of items) {
        const score = getOwnOtherScoreFromHeadToHeadItem(item);

        if (!score) {
            continue;
        }

        parsed += 1;

        if (score.left > score.right) {
            leftWins += 1;
        } else if (score.right > score.left) {
            rightWins += 1;
        } else {
            draws += 1;
        }
    }

    return {
        itemCount: items.length,
        parsedItemCount: parsed,
        leftWins,
        rightWins,
        draws,
        leftWinRate:
            parsed === 0 ? null : roundNumber(leftWins / parsed, 3),
        rightWinRate:
            parsed === 0 ? null : roundNumber(rightWins / parsed, 3)
    };
}
