import type { PlayerTtrHistoryResponse, PlayerTtrResponse } from "../../schemas.js";
import { roundNumber, asNullableNumber } from "./values.js";
import { normalizeHistoryPoints, buildHistoryStats, sortEventsOldestFirst } from "./history.js";
import { hasAuthError } from "./responses.js";

type CompareSide = "left" | "right";

type CompareLeader = CompareSide | "tie" | "unknown";

function getNumberDifference(left: number | null, right: number | null) {
    if (left === null || right === null) {
        return null;
    }

    return left - right;
}

function getLeader(
    left: number | null,
    right: number | null,
    higherIsBetter = true
): CompareLeader {
    if (left === null || right === null) {
        return "unknown";
    }

    if (left === right) {
        return "tie";
    }

    if (higherIsBetter) {
        return left > right ? "left" : "right";
    }

    return left < right ? "left" : "right";
}

function buildNumberComparison(params: {
    left: number | null;
    right: number | null;
    higherIsBetter?: boolean;
}) {
    const difference = getNumberDifference(params.left, params.right);

    return {
        left: params.left,
        right: params.right,
        difference,
        absoluteDifference:
            difference === null ? null : Math.abs(difference),
        leader: getLeader(
            params.left,
            params.right,
            params.higherIsBetter ?? true
        )
    };
}

function buildRatingOdds(leftTtr: number | null, rightTtr: number | null) {
    const difference = getNumberDifference(leftTtr, rightTtr);

    if (difference === null) {
        return {
            available: false,
            favorite: "unknown" as CompareLeader,
            ttrDifference: null,
            leftWinProbability: null,
            rightWinProbability: null
        };
    }

    const leftProbability = 1 / (1 + 10 ** (-difference / 400));
    const rightProbability = 1 - leftProbability;

    return {
        available: true,
        favorite: getLeader(leftTtr, rightTtr),
        ttrDifference: difference,
        leftWinProbability: roundNumber(leftProbability, 3),
        rightWinProbability: roundNumber(rightProbability, 3)
    };
}

export function buildPlayerSnapshot(params: {
    nuid: string;
    ttrResult: PlayerTtrResponse;
    historyResult: PlayerTtrHistoryResponse;
}) {
    const events = Array.isArray(params.historyResult.event)
        ? params.historyResult.event
        : [];

    const historyPoints = normalizeHistoryPoints(events);
    const historyStats = buildHistoryStats(historyPoints);

    const currentTtr =
        asNullableNumber(params.ttrResult.ttr) ??
        asNullableNumber(params.historyResult.ttr) ??
        historyStats.latestTtr;

    const qttr =
        asNullableNumber(params.historyResult.vq_ttr) ??
        asNullableNumber(params.historyResult.ttr_last_fixed);

    const maxTtr =
        asNullableNumber(params.historyResult.max_ttr) ??
        historyStats.maxTtr;

    return {
        nuid: params.nuid,
        available: {
            ttr: !hasAuthError(params.ttrResult) && currentTtr !== null,
            history: !hasAuthError(params.historyResult),
            any:
                (!hasAuthError(params.ttrResult) && currentTtr !== null) ||
                !hasAuthError(params.historyResult)
        },
        identity: {
            personName: params.historyResult.person_name ?? null,
            clubName: params.historyResult.club_name ?? null
        },
        ratings: {
            currentTtr,
            qttr,
            qttrDate: params.historyResult.ttr_last_fixed_date ?? null,
            maxTtr,
            maxTtrDate: params.historyResult.max_ttr_date ?? null,
            ttrDate: params.historyResult.ttr_date ?? null
        },
        history: {
            stats: historyStats,
            points: historyPoints.map((point) => ({
                date: point.date,
                ttr: point.ttr,
                label: point.label
            })),
            // Do not assume the order from myTischtennis, otherwise the oldest events may end up here
            recentEvents: sortEventsOldestFirst(events).slice(-10)
        },
        error: {
            ttr: params.ttrResult.error ?? null,
            history: params.historyResult.error ?? null
        }
    };
}

export function buildComparison(
    left: ReturnType<typeof buildPlayerSnapshot>,
    right: ReturnType<typeof buildPlayerSnapshot>
) {
    return {
        ratings: {
            currentTtr: buildNumberComparison({
                left: left.ratings.currentTtr,
                right: right.ratings.currentTtr
            }),
            qttr: buildNumberComparison({
                left: left.ratings.qttr,
                right: right.ratings.qttr
            }),
            maxTtr: buildNumberComparison({
                left: left.ratings.maxTtr,
                right: right.ratings.maxTtr
            })
        },
        history: {
            eventCount: buildNumberComparison({
                left: left.history.stats.eventCount,
                right: right.history.stats.eventCount
            }),
            totalChange: buildNumberComparison({
                left: left.history.stats.totalChange,
                right: right.history.stats.totalChange
            }),
            lastChange: buildNumberComparison({
                left: left.history.stats.lastChange,
                right: right.history.stats.lastChange
            }),
            recentChange5: buildNumberComparison({
                left: left.history.stats.recentChange5,
                right: right.history.stats.recentChange5
            }),
            recentChange10: buildNumberComparison({
                left: left.history.stats.recentChange10,
                right: right.history.stats.recentChange10
            }),
            volatility: buildNumberComparison({
                left: left.history.stats.volatility,
                right: right.history.stats.volatility,
                higherIsBetter: false
            })
        },
        odds: {
            byCurrentTtr: buildRatingOdds(
                left.ratings.currentTtr,
                right.ratings.currentTtr
            ),
            byQttr: buildRatingOdds(left.ratings.qttr, right.ratings.qttr),
            byMaxTtr: buildRatingOdds(
                left.ratings.maxTtr,
                right.ratings.maxTtr
            )
        },
        sameClub:
            left.identity.clubName !== null &&
            right.identity.clubName !== null &&
            left.identity.clubName === right.identity.clubName
    };
}

export function buildSummary(
    left: ReturnType<typeof buildPlayerSnapshot>,
    right: ReturnType<typeof buildPlayerSnapshot>,
    comparison: ReturnType<typeof buildComparison>
) {
    return {
        strongerCurrent:
            comparison.ratings.currentTtr.leader === "left"
                ? left.nuid
                : comparison.ratings.currentTtr.leader === "right"
                    ? right.nuid
                    : comparison.ratings.currentTtr.leader,
        strongerQttr:
            comparison.ratings.qttr.leader === "left"
                ? left.nuid
                : comparison.ratings.qttr.leader === "right"
                    ? right.nuid
                    : comparison.ratings.qttr.leader,
        betterRecentForm:
            comparison.history.recentChange5.leader === "left"
                ? left.nuid
                : comparison.history.recentChange5.leader === "right"
                    ? right.nuid
                    : comparison.history.recentChange5.leader,
        moreStable:
            comparison.history.volatility.leader === "left"
                ? left.nuid
                : comparison.history.volatility.leader === "right"
                    ? right.nuid
                    : comparison.history.volatility.leader,
        currentTtrDifference: comparison.ratings.currentTtr.difference,
        qttrDifference: comparison.ratings.qttr.difference,
        favoriteByCurrentTtr:
            comparison.odds.byCurrentTtr.favorite === "left"
                ? left.nuid
                : comparison.odds.byCurrentTtr.favorite === "right"
                    ? right.nuid
                    : comparison.odds.byCurrentTtr.favorite
    };
}
