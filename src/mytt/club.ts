/** Club pages and endpoints of myTischtennis (teams, schedule, head data, info). */
export { CLUB_SCHEDULE_ROUTE_ID, CLUB_LAYOUT_ROUTE_ID, CLUB_INFO_ROUTE_ID, CLUB_TEAMS_ROUTE_ID, CLUB_LINEUP_ROUTE_ID, buildClubContextPath, buildClubLineupPath } from "./club/paths.js";
export { getClubTeamsFromPage, getClubTeams, getClubSchedule } from "./club/pages.js";
export { parseFoundationYear, buildClubLogoUrl, getClubHead, getClubInfo } from "./club/info.js";
export type { ClubInfoPerson, ClubOfficial, ClubInfo, ClubHead } from "./club/info.js";
