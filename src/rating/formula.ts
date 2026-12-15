/**
 * Scaling of the rating difference: at 150 points difference the stronger player wins about 91 percent of the
 * time.
 */
export const TTR_SCALE = 150;

/** Change factor without surcharges. */
export const BASE_K = 16;

export type KFactorOptions = {
    base?: number;
    /** Surcharges, each only if its condition applies. Default 0 until the exact values are known. */
    youth?: boolean;
    fewGames?: boolean;
    youthBonus?: number;
    fewGamesBonus?: number;
};

export function kFactor(options: KFactorOptions = {}) {
    const { base = BASE_K, youth = false, fewGames = false, youthBonus = 0, fewGamesBonus = 0 } = options;

    return base + (youth ? youthBonus : 0) + (fewGames ? fewGamesBonus : 0);
}

/** Expected win probability of player A against B: 1 / (1 + 10^((B - A) / 150)). */
export function expectedResult(own: number, opponent: number) {
    return 1 / (1 + 10 ** ((opponent - own) / TTR_SCALE));
}

/** Point change for player A after a single: round((result - expectation) * k). */
export function ratingChange(params: { own: number; opponent: number; won: boolean; k?: number }) {
    const result = params.won ? 1 : 0;

    return Math.round((result - expectedResult(params.own, params.opponent)) * (params.k ?? BASE_K));
}
