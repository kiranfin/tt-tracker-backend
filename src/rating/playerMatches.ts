import type { MeetingLiveData, MeetingPlayer } from "../schemas.js";
import { normalizePlayerId } from "../mytt/rating.js";
import { asNullableNumber } from "../mytt/values.js";

export type PlayerSingle = {
    meetingId: string;
    date: string | null;
    teamHome: string | null;
    teamGuest: string | null;
    won: boolean;
    setsOwn: number;
    setsOther: number;
    opponent: {
        personId: string;
        name: string;
        /** Association and club number of the opponent, to find his public value in the club list. */
        organization: string | null;
        clubNumber: string | null;
        /** Club name from the team name, helps when searching for the Andro club number. */
        clubName: string | null;
    };
};

function playerName(player: MeetingPlayer) {
    return `${player.firstname ?? ""} ${player.lastname ?? ""}`.trim();
}

/** "TTV Pleidelsheim III" becomes "TTV Pleidelsheim". */
function toClubName(teamName: string | null | undefined) {
    const name = teamName?.replace(/\s+(?:[IVX]+|\d+)$/i, "").trim();

    return name ? name : null;
}

function asString(value: unknown) {
    return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

/**
 * Which side the player played on in this report (single or double, also by default), or null if he did not
 * take part. This reveals his team.
 */
export function getPlayerSide(meeting: MeetingLiveData, nuid: string): "home" | "guest" | null {
    const wanted = normalizePlayerId(nuid);
    const isPlayer = (player: MeetingPlayer | null | undefined) =>
        player?.person_id ? normalizePlayerId(player.person_id) === wanted : false;

    for (const match of meeting.match ?? []) {
        if (isPlayer(match.mm_player11) || isPlayer(match.mm_player12)) {
            return "home";
        }

        if (isPlayer(match.mm_player21) || isPlayer(match.mm_player22)) {
            return "guest";
        }
    }

    return null;
}

/**
 * All rated singles of a player from a match report. Doubles, walkovers and matches without a clear result
 * are dropped.
 */
export function extractPlayerSingles(
    meeting: MeetingLiveData,
    meetingId: string,
    nuid: string
): PlayerSingle[] {
    const wanted = normalizePlayerId(nuid);
    const record = meeting as Record<string, unknown>;

    const homeClubNumber = asString(record.team_home_club_nr);
    const guestClubNumber = asString(record.team_guest_club_nr);
    const meetingOrganization = asString(record.fed_nickname);

    const singles: PlayerSingle[] = [];

    for (const match of meeting.match ?? []) {
        if (match.game_type !== "single") {
            continue;
        }

        const matchRecord = match as Record<string, unknown>;

        if (matchRecord.home_wo === true || matchRecord.guest_wo === true) {
            continue;
        }

        const home = match.mm_player11;
        const guest = match.mm_player21;

        if (!home?.person_id || !guest?.person_id) {
            continue;
        }

        const isHome = normalizePlayerId(home.person_id) === wanted;
        const isGuest = normalizePlayerId(guest.person_id) === wanted;

        if (!isHome && !isGuest) {
            continue;
        }

        const setsHome = asNullableNumber(match.sets_home);
        const setsGuest = asNullableNumber(match.sets_guest);

        if (setsHome === null || setsGuest === null || setsHome === setsGuest) {
            continue;
        }

        const opponent = isHome ? guest : home;
        const opponentRecord = opponent as Record<string, unknown>;

        singles.push({
            meetingId,
            date: meeting.scheduled ?? null,
            teamHome: meeting.team_home ?? null,
            teamGuest: meeting.team_guest ?? null,
            won: isHome ? setsHome > setsGuest : setsGuest > setsHome,
            setsOwn: isHome ? setsHome : setsGuest,
            setsOther: isHome ? setsGuest : setsHome,
            opponent: {
                personId: opponent.person_id!,
                name: playerName(opponent),
                organization: asString(opponentRecord.player_fed_nickname) ?? meetingOrganization,
                clubNumber: isHome ? guestClubNumber : homeClubNumber,
                clubName: toClubName(isHome ? meeting.team_guest : meeting.team_home)
            }
        });
    }

    return singles;
}
