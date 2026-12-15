import { cacheKeys } from "../cacheKeys.js";
import {
    findPlayerInClubList,
    normalizePlayerId,
    toPublicRanks,
    toPublicRating
} from "../mytt/rating.js";
import type { ClubPlayer } from "../schemas.js";
import { getClubPlayerList } from "./club.js";
import { readByPolicy, type ResponseMeta } from "./read.js";
import { getClubSearch, getPlayerSearch } from "./search.js";

export type PlayerClub = {
    organization: string;
    clubNumber: string;
    clubName: string;
};

export type PublicPlayerHit = {
    club: PlayerClub;
    player: ClubPlayer;
    // Players in the club list (for the club rank "x of n").
    clubSize: number;
    // Origin and age of the club list the player comes from.
    meta: ResponseMeta;
};

/** "TTV Erdmannhausen (2055015)" ergibt Name und Vereinsnummer. */
function parseLicenceClub(value: string | null | undefined) {
    const match = /^(.*?)\s*\((\d+)\)\s*$/.exec(value?.trim() ?? "");

    return match ? { name: match[1].trim(), clubNumber: match[2] } : null;
}

async function loadPlayerClub(nuid: string, name: string): Promise<PlayerClub | null> {
    const wanted = normalizePlayerId(nuid);

    // Via the search services: shared cache with the app search and, on an outage, the known hits. If the
    // answer comes from the emergency search and is not enough, the search error is thrown instead of
    // returning null, otherwise a wrong "no club" would sit in the cache for the whole freshness period.
    let searchError: unknown;
    const rememberError = (error: unknown) => {
        searchError = error;
    };
    const notFound = () => {
        if (searchError !== undefined) {
            throw searchError instanceof Error ? searchError : new Error("Player search failed", { cause: searchError });
        }

        return null;
    };

    const players = (await getPlayerSearch({ query: name, page: 1, pagesize: 20 }, rememberError)).value;

    const found = players.results.find(
        (player) => normalizePlayerId(player.internal_id) === wanted
    );

    const licence = parseLicenceClub(found?.licence_club);

    if (!found || !licence) {
        return notFound();
    }

    const clubName = found.club_name?.trim() || licence.name;

    // The player search only knows the club number, the association is in the club search.
    const clubs = (await getClubSearch({ query: clubName, page: 1, pagesize: 10 }, rememberError)).value;

    const club =
        clubs.results.find(
            (candidate) =>
                candidate.clubnr === licence.clubNumber &&
                candidate.clubname?.trim() === clubName
        ) ?? clubs.results.find((candidate) => candidate.clubnr === licence.clubNumber);

    if (!club?.organization_short) {
        return notFound();
    }

    return {
        organization: club.organization_short.toUpperCase(),
        clubNumber: licence.clubNumber,
        clubName
    };
}

/** Club of a player through the public player and club search, cached per player. */
export async function resolvePlayerClub(params: { nuid: string; name: string }) {
    const result = await readByPolicy<PlayerClub | null>({
        kind: "PLAYER_CLUB",
        key: cacheKeys.playerClub(normalizePlayerId(params.nuid)),
        load: () => loadPlayerClub(params.nuid, params.name)
    });

    return result.value;
}

/**
 * Find the player including the club list. First in the given club, otherwise via the name in the club
 * according to the search (e.g. if the profile was opened with NUID and name only or the player changed
 * club).
 */
export async function lookupPublicPlayer(params: {
    nuid: string;
    name?: string;
    organization?: string;
    clubNumber?: string;
    clubName?: string;
}): Promise<PublicPlayerHit | null> {
    const tried = new Set<string>();

    async function tryClub(club: { organization: string; clubNumber: string; clubName?: string }) {
        const key = `${club.organization}:${club.clubNumber}`;

        if (tried.has(key)) {
            return null;
        }

        tried.add(key);

        const list = await getClubPlayerList(club);
        const player = findPlayerInClubList(list.value.data, params.nuid);

        if (!player) {
            return null;
        }

        return {
            club: {
                organization: club.organization,
                clubNumber: club.clubNumber,
                clubName: club.clubName ?? player.club_name ?? ""
            },
            player,
            clubSize: list.value.data.length,
            meta: list.meta
        } satisfies PublicPlayerHit;
    }

    if (params.organization && params.clubNumber) {
        const hit = await tryClub({
            organization: params.organization,
            clubNumber: params.clubNumber,
            clubName: params.clubName
        });

        if (hit) {
            return hit;
        }
    }

    const name = params.name?.trim();

    if (!name) {
        return null;
    }

    const club = await resolvePlayerClub({ nuid: params.nuid, name });

    return club ? tryClub(club) : null;
}

/** Public TTR and ranks from the Andro ranking of the club, without a myTischtennis login. */
export async function getPublicPlayerRating(params: {
    nuid: string;
    name: string;
    organization: string;
    clubNumber: string;
    clubName?: string;
}) {
    const hit = await lookupPublicPlayer(params);
    const rating = hit ? toPublicRating(hit.player, String(hit.meta.fetchedAt)) : null;

    return {
        value: {
            nuid: params.nuid,
            available: rating !== null,
            rating,
            // From the same club row as the TTR, costs no further fetch.
            ranks: hit ? toPublicRanks(hit.player, hit.clubSize) : null,
            club: hit?.club ?? null
        },
        meta: hit ? hit.meta : ({ source: "upstream" } satisfies ResponseMeta)
    };
}
