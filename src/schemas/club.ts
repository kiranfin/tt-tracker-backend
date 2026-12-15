import { z } from "zod";
import { StringOrNumberSchema } from "./common.js";

export const ClubSearchItemSchema = z.object({
    external_id: z.string().nullable().optional(),
    clubname: z.string().nullable().optional(),
    clubnr: z.string().nullable().optional(),
    organization_id: z.number().nullable().optional(),
    organization_name: z.string().nullable().optional(),
    organization_short: z.string().nullable().optional()
});

export const ClubSearchResponseSchema = z.object({
    results: z.array(ClubSearchItemSchema).default([]),
    total_count: z.number().optional(),
    pages_count: z.number().optional(),
    page: z.number().optional(),
    pagesize: z.number().optional()
});

export const ClubTeamSchema = z.object({
    season: z.string().nullable().optional(),
    team_id: StringOrNumberSchema.nullable().optional(),
    group_id: StringOrNumberSchema.nullable().optional(),
    team_name: z.string().nullable().optional(),
    points_won: StringOrNumberSchema.nullable().optional(),
    points_lost: StringOrNumberSchema.nullable().optional(),
    table_rank: StringOrNumberSchema.nullable().optional(),
    league_name: z.string().nullable().optional(),
    team_organisation_short: z.string().nullable().optional(),
    // Only from the club page (HTML fallback): number in the competition and abbreviation of the lineup
    // ("Erwachsene", "J 19").
    team_nr: StringOrNumberSchema.nullable().optional(),
    contest_type: z.string().nullable().optional()
});

export const ClubTeamsResponseSchema = z.object({
    data: z.array(ClubTeamSchema).default([]),
    error: z.unknown().nullable().optional()
});

// Head of the club page (layout loader), the only source for the logo ID.
export const ClubHeadDataResponseSchema = z
    .object({
        headData: z
            .object({
                club_nr: z.string().nullable().optional(),
                logo_id: z.string().nullable().optional(),
                club_name: z.string().nullable().optional(),
                region_name: z.string().nullable().optional(),
                foundation_year: z.string().nullable().optional()
            })
            .passthrough()
            .nullable()
            .optional()
    })
    .passthrough();

// Address, venue or official. "website" often contains only a hint text for venues.
export const ClubInfoContactSchema = z
    .object({
        label: z.string().nullable().optional(),
        role: z.string().nullable().optional(),
        contact_name: z.string().nullable().optional(),
        street: z.string().nullable().optional(),
        zipcode: z.string().nullable().optional(),
        city: z.string().nullable().optional(),
        website: z.string().nullable().optional(),
        email_home: z.string().nullable().optional(),
        email_work: z.string().nullable().optional(),
        phone_home: z.string().nullable().optional(),
        phone_work: z.string().nullable().optional(),
        phone_mobile: z.string().nullable().optional()
    })
    .passthrough();

export const ClubInfoResponseSchema = z
    .object({
        data: z
            .object({
                club_nr: z.string().nullable().optional(),
                club_name: z.string().nullable().optional(),
                club_infos: z
                    .object({
                        club_contacts: z.array(ClubInfoContactSchema).nullable().optional(),
                        club_officials: z.array(ClubInfoContactSchema).nullable().optional()
                    })
                    .passthrough()
                    .nullable()
                    .optional(),
                region_name: z.string().nullable().optional(),
                foundation_year: z.string().nullable().optional(),
                organization_name: z.string().nullable().optional()
            })
            .passthrough()
            .nullable()
            .optional(),
        season: z.string().nullable().optional(),
        association: z.string().nullable().optional(),
        error: z.unknown().nullable().optional()
    })
    .passthrough();

export const ClubPlayerSchema = z
    .object({
        person_id: z.string().nullable().optional(),
        internal_id: z.string().nullable().optional(),

        firstname: z.string().nullable().optional(),
        lastname: z.string().nullable().optional(),
        full_name: z.string().nullable().optional(),

        ttr: StringOrNumberSchema.nullable().optional(),
        qttr: StringOrNumberSchema.nullable().optional(),
        player_qttr: StringOrNumberSchema.nullable().optional(),

        rank: StringOrNumberSchema.nullable().optional(),
        club_rank: StringOrNumberSchema.nullable().optional(),
        global_rank: StringOrNumberSchema.nullable().optional(),
        national_rank: StringOrNumberSchema.nullable().optional(),

        gender: z.string().nullable().optional(),
        gender_raw: z.string().nullable().optional(),
        country: z.string().nullable().optional(),
        continent: z.string().nullable().optional(),

        club_nr: z.string().nullable().optional(),
        clicktt_club_id: z.string().nullable().optional(),
        club_name: z.string().nullable().optional(),
        association: z.string().nullable().optional(),

        match_count: StringOrNumberSchema.nullable().optional(),
        few_games: StringOrNumberSchema.nullable().optional(),
        last_year_no_games: z.string().nullable().optional(),

        club_sex_rank: StringOrNumberSchema.nullable().optional(),
        german_sex_rank: StringOrNumberSchema.nullable().optional(),

        external_id: z.string().nullable().optional(),
        player_url: z.string().nullable().optional(),

        ranking_id: z.string().nullable().optional()
    })
    .passthrough();

export const ClubPlayersResponseSchema = z
    .object({
        data: z.array(ClubPlayerSchema).default([]),
        pagination: z
            .object({
                page: z.number().optional(),
                page_size: z.number().optional(),
                pages_count: z.number().optional(),
                total_count: z.number().optional(),
                max_rows: z.number().nullable().optional()
            })
            .passthrough(),
        access_level: z.string().nullable().optional(),
        source_path: z.string().nullable().optional(),
        page_url: z.string().nullable().optional(),
        resolved_club_nr: z.string().nullable().optional(),
        requested_club_nr: z.string().nullable().optional(),
        resolution_source: z
            .enum(["explicit", "cache", "manual_override", "direct", "dynamic_search", "unresolved"])
            .nullable()
            .optional(),
        error: z.unknown().nullable().optional()
    })
    .passthrough();

/** One row of the Andro ranking, same shape as in the club list plus `position` (rank in the filter). */
export const AndroRankingEntrySchema = ClubPlayerSchema.extend({
    position: StringOrNumberSchema.nullable().optional()
});

/** One fetch (up to 100 rows) of the ranking including the association list for the filter menu. */
export const AndroRankingChunkSchema = z.object({
    entries: z.array(AndroRankingEntrySchema),
    // Rows in the filter according to myTT, without a login at most `max_rows`.
    total: z.number(),
    max_rows: z.number().nullable(),
    associations: z.array(
        z.object({
            name: z.string(),
            pattern: z.string()
        })
    )
});

export const ClubScheduleLocationSchema = z
    .object({
        label: z.string().nullable().optional(),
        city: z.string().nullable().optional()
    })
    .passthrough();

export const ClubScheduleMeetingSchema = z
    .object({
        date: z.string().nullable().optional(),
        state: z.string().nullable().optional(),
        team_home: z.string().nullable().optional(),
        team_away: z.string().nullable().optional(),
        team_home_id: z.union([z.string(), z.number()]).nullable().optional(),
        team_away_id: z.union([z.string(), z.number()]).nullable().optional(),
        matches_won: z.union([z.string(), z.number()]).nullable().optional(),
        matches_lost: z.union([z.string(), z.number()]).nullable().optional(),
        meeting_id: z.union([z.string(), z.number()]).nullable().optional(),
        league_name: z.string().nullable().optional(),
        league_short_name: z.string().nullable().optional(),
        location: ClubScheduleLocationSchema.nullable().optional()
    })
    .passthrough();

export const ClubScheduleResponseSchema = z
    .object({
        data: z
            .object({
                head_infos: z.record(z.unknown()).nullable().optional(),
                club_name: z.string().nullable().optional(),
                meetings: z.array(ClubScheduleMeetingSchema).optional().default([]),
                meetings_by_date: z.unknown().optional()
            })
            .passthrough(),
        season: z.string().nullable().optional(),
        association: z.string().nullable().optional(),
        error: z.unknown().nullable().optional()
    })
    .passthrough();

export type ClubScheduleResponse = z.infer<typeof ClubScheduleResponseSchema>;

export type ClubSearchItem = z.infer<typeof ClubSearchItemSchema>;

export type ClubSearchResponse = z.infer<typeof ClubSearchResponseSchema>;

export type ClubTeam = z.infer<typeof ClubTeamSchema>;

export type ClubTeamsResponse = z.infer<typeof ClubTeamsResponseSchema>;

export type ClubHeadDataResponse = z.infer<typeof ClubHeadDataResponseSchema>;

export type ClubInfoContact = z.infer<typeof ClubInfoContactSchema>;

export type ClubInfoResponse = z.infer<typeof ClubInfoResponseSchema>;

export type ClubPlayer = z.infer<typeof ClubPlayerSchema>;

export type ClubPlayersResponse = z.infer<typeof ClubPlayersResponseSchema>;

export type AndroRankingEntry = z.infer<typeof AndroRankingEntrySchema>;

export type AndroRankingChunk = z.infer<typeof AndroRankingChunkSchema>;
