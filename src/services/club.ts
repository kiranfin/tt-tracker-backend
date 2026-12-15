import { cacheKeys } from "../cacheKeys.js";
import { config } from "../config.js";
import { peekCached, peekUsableCached, putCached } from "../cache/index.js";
import { getClubPlayersFromAndroRanking, type ResolvedAndroClubNrStore } from "../mytt/androRanking.js";
import {
    getClubHead,
    getClubInfo,
    getClubSchedule,
    getClubTeams,
    type ClubHead
} from "../mytt/club.js";
import { DATA_POLICIES, getFreshMs } from "../policies.js";
import type { ClubPlayersResponse, ClubScheduleResponse } from "../schemas.js";
import { runWithDataKind } from "../upstream/dataKind.js";
import { getRelayState } from "../upstream/relay.js";
import { clubScheduleEntries } from "../utils/clubSchedule.js";
import { getCurrentSeasonSegment } from "../utils/season.js";
import { scheduleBackground } from "./jobs.js";
import { readByPolicy, type ServiceResult } from "./read.js";


/** Small lookup for the resolved Andro club number, stored in the normal cache. */
const androClubNrStore: ResolvedAndroClubNrStore = {
    get: (organization, clubNumber) =>
        peekCached<string>(cacheKeys.androClubNr(organization, clubNumber)),
    set: (organization, clubNumber, androClubNr) =>
        putCached(
            cacheKeys.androClubNr(organization, clubNumber),
            androClubNr,
            getFreshMs("ANDRO_CLUB_NR", androClubNr)
        )
};

// Head (logo) per club, cached independent of the season. Info page and logo endpoint share the entry.
function readClubHead(organization: string, clubNumber: string, season = getCurrentSeasonSegment()) {
    return readByPolicy({
        kind: "CLUB_HEAD",
        key: cacheKeys.clubHead(organization, clubNumber),
        load: () => getClubHead({ organization, clubNumber, season })
    });
}

export type ClubLogoResult = {
    // { "TTBW:2055064": url | null }, null means: the club has no logo.
    logos: Record<string, string | null>;
    // Clubs whose logo is still missing. They are loaded in the background, the app asks again later.
    pending: string[];
};

/**
 * Logos for several clubs. Returns what is already in the cache.
 *
 * Without device relay, missing (or expired) logos are scheduled as background jobs, so a response never triggers more than zero fetches.
 *
 * With device relay no server jobs run (they would bypass the relay and cost the server IP). Instead the first `relay.logoHeadsPerCall` clubs without a usable entry are fetched through the phone: if the answer is missing in the inbox, the request is in relay.misses and the app fetches it. The order is stable, at the next call the same clubs are the first missing ones again. After that the cap is reached, no new misses arise, and the rest follows at a later call.
 */
export async function getClubLogos(refs: string[]): Promise<ClubLogoResult> {
    const logos: Record<string, string | null> = {};
    const pending: string[] = [];
    const relay = getRelayState();
    let headsLeft = relay ? config.relay.logoHeadsPerCall : 0;

    for (const ref of refs) {
        const [organization, clubNumber] = ref.split(":") as [string, string];
        const key = cacheKeys.clubHead(organization, clubNumber);
        const usable = peekUsableCached<ClubHead>(key);

        if (usable) {
            logos[ref] = usable.logoUrl;
            continue;
        }

        if (!relay) {
            pending.push(ref);

            if (peekCached<ClubHead>(key) === undefined) {
                scheduleBackground(`club-head:${ref}`, () => readClubHead(organization, clubNumber));
            }

            continue;
        }

        if (headsLeft > 0) {
            headsLeft -= 1;

            try {
                const head = await readClubHead(organization, clubNumber);

                logos[ref] = head.value.logoUrl;

                continue;
            } catch {
                // RelayRequiredError: the miss is in relay.misses and goes to the app with the answer.
                // Another error: the club stays open.
            }
        }

        pending.push(ref);
    }

    return { logos, pending };
}

export function getClubInfoData(params: {
    organization: string;
    clubNumber: string;
    season: string;
    clubSlug: string;
}) {
    return readByPolicy({
        kind: "CLUB_INFO",
        key: cacheKeys.clubInfo(params.organization, params.clubNumber, params.season),
        load: () =>
            getClubInfo(
                params,
                async () =>
                    (await readClubHead(params.organization, params.clubNumber, params.season)).value
            )
    });
}

export function getClubTeamList(params: { organization: string; clubNumber: string }) {
    return readByPolicy({
        kind: "CLUB_TEAMS",
        key: cacheKeys.clubTeams(params.organization, params.clubNumber),
        load: () => getClubTeams(params)
    });
}

/**
 * Looks up the Andro club number in the background and, on success, stores the complete list under the key
 * under which the unresolved (empty) list was last delivered.
 */
function scheduleCandidateSearch(
    key: string,
    params: { organization: string; clubNumber: string; androClubNr?: string; clubName?: string }
) {
    scheduleBackground(`andro-candidates:${key}`, async () => {
        const list = await runWithDataKind("CLUB_PLAYERS", () =>
            getClubPlayersFromAndroRanking({ ...params, resolved: androClubNrStore })
        );

        if (list.data.length > 0) {
            putCached(
                key,
                list,
                getFreshMs("CLUB_PLAYERS", list),
                DATA_POLICIES.CLUB_PLAYERS.staleMax
            );
        }
    });
}

/**
 * Club list from the Andro ranking through the cache. One place for the cache key so the club route and the
 * rating search use the same entry (the club name is not part of the key).
 */
export async function getClubPlayerList(params: {
    organization: string;
    clubNumber: string;
    androClubNr?: string;
    clubName?: string;
}): Promise<ServiceResult<ClubPlayersResponse>> {
    const baseKey = cacheKeys.clubPlayers(params.organization, params.clubNumber, params.androClubNr);

    const read = (key: string) =>
        readByPolicy({
            kind: "CLUB_PLAYERS",
            key,
            load: () =>
                getClubPlayersFromAndroRanking({
                    ...params,
                    resolved: androClubNrStore,
                    // The candidate search costs up to 8 fetches: never while a user is waiting.
                    deferCandidateSearch: () => scheduleCandidateSearch(key, params)
                })
        });

    const result = await read(baseKey);

    // Without a name the Andro club number sometimes cannot be resolved on the first fetch. An empty list
    // from such a call must not block the callers that bring the name.
    const clubName = params.clubName?.trim();

    if (result.value.data.length === 0 && clubName && !params.androClubNr?.trim()) {
        return read(cacheKeys.clubPlayersByName(baseKey, clubName));
    }

    return result;
}

/** Club schedule through the cache. The club route and the TTR estimate share the entry. */
export function getClubScheduleData(params: {
    organization: string;
    clubNumber: string;
    season: string;
    clubSlug: string;
    dateStart?: string;
    dateEnd?: string;
}) {
    return readByPolicy({
        kind: "CLUB_SCHEDULE",
        key: cacheKeys.clubSchedule(params),
        load: () => getClubSchedule(params)
    });
}

/** All matches of the schedule, flat in `meetings` or under date keys depending on the response. */
export function getClubScheduleMeetings(schedule: ClubScheduleResponse): Record<string, unknown>[] {
    const data = schedule.data as Record<string, unknown>;

    return clubScheduleEntries(data).filter(
        (meeting): meeting is Record<string, unknown> =>
            typeof meeting === "object" && meeting !== null && !Array.isArray(meeting)
    );
}
