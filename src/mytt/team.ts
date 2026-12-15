/** Team pages and endpoints of myTischtennis (players, schedule, infos, balances). */
export { TEAM_INFOS_ROUTE_ID, TEAM_SCHEDULE_ROUTE_ID, TEAM_BALANCES_ROUTE_ID, buildTeamContextPath, buildTeamInfosPagePath } from "./team/paths.js";
export { pickLineup } from "./team/lineup.js";
export type { ClubLineupRef, TeamPagesStore } from "./team/lineup.js";
export { getTeamPlayers, getTeamSimpleSchedule, getTeamInfos, getTeamSchedule, getTeamBalances } from "./team/endpoints.js";
