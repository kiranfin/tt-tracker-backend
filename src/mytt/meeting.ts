import { MeetingLiveResponseSchema } from "../schemas.js";
import type { MeetingLiveResponse } from "../schemas.js";
import { fetchWithFallback } from "../sources/fetchWithFallback.js";
import {
    buildMeetingReportPagePath,
    meetingReportToApiResponse,
    MEETING_REPORT_ROUTE_ID
} from "../sources/html/meetingReport.js";
import { getRouteDataFromPage } from "../sources/html/pageRoute.js";
import { parseUpstream } from "../upstream/parse.js";
import { getJsonFromMytt } from "./request.js";

/**
 * Match report: JSON API first, on an API outage the match report page (own lane, keeps running during an API
 * outage). Both share the quota, nothing is saved, resilience is gained.
 */
export async function getMeetingLive(params: {
    meetingId: string;
}): Promise<MeetingLiveResponse> {
    return fetchWithFallback({
        name: "meeting_live",
        primary: () =>
            getJsonFromMytt({
                path: `/api/meeting/${encodeURIComponent(params.meetingId)}/live`,
                schema: MeetingLiveResponseSchema
            }),
        fallback: async () => {
            const { routeData } = await getRouteDataFromPage({
                path: buildMeetingReportPagePath(params.meetingId),
                routeId: MEETING_REPORT_ROUTE_ID
            });

            return parseUpstream(
                MeetingLiveResponseSchema,
                meetingReportToApiResponse(routeData),
                "meeting_live:html"
            );
        }
    });
}
