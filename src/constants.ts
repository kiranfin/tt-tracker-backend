export const TTR_ESTIMATE = {
    // All past meetings of the season. Stored reports cost nothing, the load is limited by MAX_NEW_MEETINGS.
    MAX_MEETINGS: 300,
    // New reports a request loads from myTischtennis at most. The rest follows with the next calls.
    MAX_NEW_MEETINGS: 10,
    // Matches of other teams of the club (e.g. substitute appearances) that are loaded additionally once the
    // player's team is known. The player's own matches always come first and complete.
    MAX_OTHER_TEAM_MEETINGS: 10,
    MAX_OPPONENT_CLUBS: 24,
    // One estimate loads up to 10 new reports and 24 club lists. In quick succession this triggers a 429 at
    // myTischtennis, even if the 30 minute quota is far from used up.
    CONCURRENCY: 2,
    // How many days the public value lags behind the match reports. 0 until the freshness of the Andro
    // ranking is verified: then every played single is already in the public value.
    PUBLIC_RATING_LAG_DAYS: 0
} as const;
