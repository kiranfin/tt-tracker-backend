import { ClubHeadDataResponseSchema, ClubInfoResponseSchema } from "../../schemas.js";
import type { ClubInfoContact } from "../../schemas.js";
import { UpstreamFormatError } from "../../upstream/errors.js";
import { getRouteDataWithHtmlFallback } from "../request.js";
import { buildClubContextPath, CLUB_LAYOUT_ROUTE_ID, CLUB_INFO_ROUTE_ID } from "./paths.js";

export type ClubInfoPerson = {
    label: string | null;
    name: string | null;
    street: string | null;
    zipcode: string | null;
    city: string | null;
    website: string | null;
    note: string | null;
    email: string | null;
    phone: string | null;
};

export type ClubOfficial = {
    role: string | null;
    name: string | null;
    email: string | null;
    phone: string | null;
};

// Prepared club info from layout (logo) and info page.
export type ClubInfo = {
    clubNumber: string;
    clubName: string | null;
    logoUrl: string | null;
    region: string | null;
    foundationYear: number | null;
    organizationName: string | null;
    association: string;
    season: string;
    contact: ClubInfoPerson | null;
    venues: ClubInfoPerson[];
    officials: ClubOfficial[];
};

const CLUB_LOGO_BASE_URL = "https://ttde-portal.liga.nu/rs/2014/images/";

function clean(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

function isWebsite(value: string | null) {
    return Boolean(value && /^(https?:\/\/|www\.)\S+$/i.test(value));
}

// Layout returns "1985-01-01 00:00:00", the info page the same day as UTC ("1984-12-31T23:00:00.000+00:00").
export function parseFoundationYear(value: string | null | undefined): number | null {
    const text = clean(value);
    if (!text) return null;

    if (!text.includes("T")) {
        const year = Number(text.slice(0, 4));
        return Number.isInteger(year) && year > 1800 ? year : null;
    }

    const date = new Date(text);
    if (Number.isNaN(date.getTime())) return null;

    return new Date(date.getTime() + 12 * 60 * 60 * 1000).getUTCFullYear();
}

function toPerson(entry: ClubInfoContact): ClubInfoPerson {
    const website = clean(entry.website);

    return {
        label: clean(entry.label),
        name: clean(entry.contact_name),
        street: clean(entry.street),
        zipcode: clean(entry.zipcode),
        city: clean(entry.city),
        website: isWebsite(website) ? website : null,
        note: isWebsite(website) ? null : website,
        email: clean(entry.email_home) ?? clean(entry.email_work),
        phone: clean(entry.phone_home) ?? clean(entry.phone_work) ?? clean(entry.phone_mobile)
    };
}

// Officials deliberately without private address, only role, name and way to contact.
function toOfficial(entry: ClubInfoContact): ClubOfficial {
    return {
        role: clean(entry.role),
        name: clean(entry.contact_name),
        email: clean(entry.email_home) ?? clean(entry.email_work),
        phone: clean(entry.phone_mobile) ?? clean(entry.phone_home) ?? clean(entry.phone_work)
    };
}

// Head of the club page. It is the only way to get the logo ID, the club search returns none.
export type ClubHead = {
    // null if click-tt does not know the club under this association
    clubNumber: string | null;
    clubName: string | null;
    logoUrl: string | null;
    region: string | null;
    foundationYear: number | null;
};

export function buildClubLogoUrl(logoId: string) {
    return `${CLUB_LOGO_BASE_URL}${encodeURIComponent(logoId)}?pixelHeight=160&onlyScaleSmaller=true&quality=0.9`;
}

export async function getClubHead(params: {
    organization: string;
    clubNumber: string;
    season: string;
    clubSlug?: string;
}): Promise<ClubHead> {
    const response = await getRouteDataWithHtmlFallback({
        name: "club_layout",
        path: buildClubContextPath({
            association: params.organization,
            season: params.season,
            clubNumber: params.clubNumber,
            clubSlug: params.clubSlug,
            page: "info"
        }),
        searchParams: new URLSearchParams({ _data: CLUB_LAYOUT_ROUTE_ID }),
        schema: ClubHeadDataResponseSchema
    });

    const headData = response.headData;
    const logoId = clean(headData?.logo_id);

    return {
        clubNumber: clean(headData?.club_nr),
        clubName: clean(headData?.club_name),
        logoUrl: logoId ? buildClubLogoUrl(logoId) : null,
        region: clean(headData?.region_name),
        foundationYear: parseFoundationYear(headData?.foundation_year)
    };
}

type ClubInfoParams = {
    organization: string;
    clubNumber: string;
    season: string;
    clubSlug?: string;
};

// loadHead lets the caller take the head from the cache (the logo endpoint uses the same one).
export async function getClubInfo(
    params: ClubInfoParams,
    loadHead: () => Promise<ClubHead> = () => getClubHead(params)
): Promise<ClubInfo> {
    const path = buildClubContextPath({
        association: params.organization,
        season: params.season,
        clubNumber: params.clubNumber,
        clubSlug: params.clubSlug,
        page: "info"
    });

    // The logo is only a bonus, an error in the layout loader must not block the info.
    const [info, head] = await Promise.all([
        getRouteDataWithHtmlFallback({
            name: "club_info",
            path,
            searchParams: new URLSearchParams({ _data: CLUB_INFO_ROUTE_ID }),
            schema: ClubInfoResponseSchema,
            validate: (value, source) => {
                if (!clean(value.data?.club_nr) && !clean(value.data?.club_name)) {
                    throw new UpstreamFormatError(source, ["data.club_nr und data.club_name fehlen"]);
                }

                return value;
            }
        }),
        loadHead().catch(() => null)
    ]);

    const data = info.data;
    const contacts = data?.club_infos?.club_contacts ?? [];
    const officials = data?.club_infos?.club_officials ?? [];

    const venues = contacts.filter((entry) => /spiellokal/i.test(entry.label ?? "")).map(toPerson);
    const contactEntry = contacts.find((entry) => !/spiellokal/i.test(entry.label ?? ""));

    return {
        clubNumber: clean(data?.club_nr) ?? params.clubNumber,
        clubName: clean(data?.club_name) ?? head?.clubName ?? null,
        logoUrl: head?.logoUrl ?? null,
        region: clean(data?.region_name) ?? head?.region ?? null,
        foundationYear: head?.foundationYear ?? parseFoundationYear(data?.foundation_year),
        organizationName: clean(data?.organization_name),
        association: params.organization,
        season: params.season,
        contact: contactEntry ? toPerson(contactEntry) : null,
        venues,
        officials: officials.map(toOfficial).filter((official) => official.name)
    };
}
