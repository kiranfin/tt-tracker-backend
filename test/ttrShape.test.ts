import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toTtrHistoryData } from "../src/services/ttrShape.js";
import type { PlayerTtrHistoryResponse } from "../src/schemas.js";

function history(extra: Record<string, unknown>): PlayerTtrHistoryResponse {
    return { event: [], ...extra } as PlayerTtrHistoryResponse;
}

describe("toTtrHistoryData qttr", () => {
    it("prefers vq_ttr", () => {
        assert.equal(toTtrHistoryData("1", history({ vq_ttr: 1500, ttr_last_fixed: "1400" })).qttr, 1500);
    });

    it("falls back to the last fixed value, also when it is a string", () => {
        assert.equal(toTtrHistoryData("1", history({ ttr_last_fixed: "1400" })).qttr, 1400);
    });

    it("is null when neither value exists (not 0 and not NaN)", () => {
        assert.equal(toTtrHistoryData("1", history({})).qttr, null);
        assert.equal(toTtrHistoryData("1", history({ ttr_last_fixed: null })).qttr, null);
    });
});
