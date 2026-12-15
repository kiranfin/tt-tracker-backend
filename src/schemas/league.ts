import { z } from "zod";
import { StringOrNumberSchema } from "./common.js";

export const LeagueTableRowSchema = z.object({
    club_id: StringOrNumberSchema.nullable().optional(),
    team_id: StringOrNumberSchema.nullable().optional(),
    team_name: z.string().nullable().optional(),

    table_rank: StringOrNumberSchema.nullable().optional(),

    points_won: StringOrNumberSchema.nullable().optional(),
    points_lost: StringOrNumberSchema.nullable().optional(),

    meetings_count: StringOrNumberSchema.nullable().optional(),
    meetings_won: StringOrNumberSchema.nullable().optional(),
    meetings_tie: StringOrNumberSchema.nullable().optional(),
    meetings_lost: StringOrNumberSchema.nullable().optional(),

    matches_won: StringOrNumberSchema.nullable().optional(),
    matches_lost: StringOrNumberSchema.nullable().optional(),
    matches_relation: z.string().nullable().optional(),

    sets_won: StringOrNumberSchema.nullable().optional(),
    sets_lost: StringOrNumberSchema.nullable().optional(),
    sets_relation: z.string().nullable().optional(),

    games_won: StringOrNumberSchema.nullable().optional(),
    games_lost: StringOrNumberSchema.nullable().optional(),
    games_relation: z.string().nullable().optional(),

    tendency: z.string().nullable().optional(),
    rise_fall_state: z.string().nullable().optional(),
    promotion_state: z
        .enum(["promotion", "promotionPlayoff", "relegation", "relegationPlayoff", "none"])
        .nullable()
        .optional(),
    is_excluded: z.boolean().nullable().optional(),
    is_excluded_date: z.string().nullable().optional(),
    is_excluded_text: z.string().nullable().optional()
});

export const LeagueTableResponseSchema = z.object({
    data: z.array(LeagueTableRowSchema).default([]),
    error: z.unknown().nullable().optional()
});

export const LocationSchema = z.object({
    zip: z.string().nullable().optional(),
    city: z.string().nullable().optional(),
    label: z.string().nullable().optional(),
    street: z.string().nullable().optional(),
    country: z.string().nullable().optional()
});

export const LeagueScheduleMeetingSchema = z.object({
    date: z.string().nullable().optional(),
    end_date: z.string().nullable().optional(),

    live: z.boolean().nullable().optional(),
    state: z.string().nullable().optional(),

    league_id: StringOrNumberSchema.nullable().optional(),
    league_name: z.string().nullable().optional(),
    league_short_name: z.string().nullable().optional(),
    league_org_short_name: z.string().nullable().optional(),

    team_home: z.string().nullable().optional(),
    team_away: z.string().nullable().optional(),
    team_home_id: StringOrNumberSchema.nullable().optional(),
    team_away_id: StringOrNumberSchema.nullable().optional(),
    team_home_club_id: StringOrNumberSchema.nullable().optional(),
    team_away_club_id: StringOrNumberSchema.nullable().optional(),

    meeting_id: StringOrNumberSchema.nullable().optional(),
    meeting_number: StringOrNumberSchema.nullable().optional(),

    matches_won: StringOrNumberSchema.nullable().optional(),
    matches_lost: StringOrNumberSchema.nullable().optional(),

    round_name: z.string().nullable().optional(),
    round_type: StringOrNumberSchema.nullable().optional(),

    location: LocationSchema.nullable().optional(),

    is_confirmed: z.boolean().nullable().optional(),
    is_meeting_complete: z.boolean().nullable().optional(),
    is_provisionally_recorded: z.boolean().nullable().optional(),
    nu_score_live_enabled: z.boolean().nullable().optional(),

    pdf_url: z.string().nullable().optional()
});

export const LeagueScheduleDateGroupSchema = z.record(
    z.array(LeagueScheduleMeetingSchema)
);

export const LeagueScheduleResponseSchema = z.object({
    season: z.string().nullable().optional(),
    association: z.string().nullable().optional(),
    groupname: z.string().nullable().optional(),
    urlid: StringOrNumberSchema.nullable().optional(),
    season_filter: z.string().nullable().optional(),
    seasonType: z.string().nullable().optional(),
    filter: z.string().nullable().optional(),
    error: z.unknown().nullable().optional(),

    data: z.object({
        remarks: z.unknown().nullable().optional(),
        meetings: z.array(LeagueScheduleDateGroupSchema).default([]),
        round_type: z.string().nullable().optional(),
        pdf_version_url: z.string().nullable().optional(),
        pdf_materials_url: z.string().nullable().optional()
    }).optional()
});

export type LeagueScheduleMeeting = z.infer<typeof LeagueScheduleMeetingSchema>;

export type LeagueScheduleResponse = z.infer<typeof LeagueScheduleResponseSchema>;

export type LeagueTableRow = z.infer<typeof LeagueTableRowSchema>;

export type LeagueTableResponse = z.infer<typeof LeagueTableResponseSchema>;
