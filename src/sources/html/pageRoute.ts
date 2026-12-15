import { fetchHtmlPage } from "./fetchPage.js";
import { getRouteDataFromHtml, type JsonRecord } from "./remixContext.js";

/**
 * Counterpart of `getJsonFromMytt` with `?_data=<routeId>`: loads the normal page and reads the embedded
 * loader data of the route from it. The result has the same shape as the JSON response, so the existing zod
 * schemas fit directly.
 */
export async function getRouteDataFromPage(params: {
    path: string;
    searchParams?: URLSearchParams;
    routeId: string;
}): Promise<{ routeData: JsonRecord; html: string }> {
    const searchParams = new URLSearchParams(params.searchParams);
    searchParams.delete("_data");

    const html = await fetchHtmlPage({
        path: params.path,
        searchParams
    });

    return {
        routeData: getRouteDataFromHtml(html, params.routeId),
        html
    };
}
