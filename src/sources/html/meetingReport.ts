import { RemixContextParseError, type JsonRecord } from "./remixContext.js";

// Route of the match report page. Its loader returns the same report as /api/meeting/<id>/live, only under
// `meetingReport` instead of `data`.
export const MEETING_REPORT_ROUTE_ID =
    "routes/click-tt+/$association+/$season+/$type+/$groupname.gruppe.$urlid+/spielbericht.$meeting_id.$meeting_name";

/**
 * Path of the match report page from the meeting ID only. Association, season, league, group and names are
 * not evaluated by the loader (checked with placeholders only), the route just requires the segments to be
 * present. So the fallback needs no context that the backend does not know during an API outage.
 */
export function buildMeetingReportPagePath(meetingId: string): string {
    return `/click-tt/x/x/ligen/x/gruppe/x/spielbericht/${encodeURIComponent(meetingId)}/x`;
}

/** Loader data of the page in the shape of the API response ({ data: report }) so the same schemas fit. */
export function meetingReportToApiResponse(routeData: JsonRecord): { data: JsonRecord; error: null } {
    const report = routeData.meetingReport;

    if (typeof report !== "object" || report === null || Array.isArray(report)) {
        throw new RemixContextParseError("Spielbericht loader data has no meetingReport.");
    }

    return { data: report as JsonRecord, error: null };
}
