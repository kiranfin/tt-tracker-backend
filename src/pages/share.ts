import { z } from "zod";
import { config } from "../config.js";
import { escapeHtml, renderPage } from "./html.js";

// Die Seiten hinter geteilten Links (/s/p/..., /s/m/..., /s/c/..., /s/t/...). Das Backend fragt myTischtennis hier nie
// ab: die App legt die Anzeige Daten selbst in den Link. Deshalb ist alles, was auf der Seite steht, eine Angabe des
// Absenders, ohne Gewähr, und läuft durch escapeHtml.

export type ShareKind = "player" | "match" | "club" | "team";

const MAX_VALUE = 200;

const Text = z.string().trim().max(MAX_VALUE).optional();

// Nummern und Schlüssel der App Routen: Ziffern, Buchstaben und ein paar Trenner (Vereinsschlüssel "TTBW:123").
export const ShareIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);

const QUERY_SCHEMAS = {
    // n Name, c Verein, r TTR
    player: z.object({ n: Text, c: Text, r: z.string().trim().regex(/^\d{3,5}$/).optional() }),
    // h Heim, a Gast, s Stand, l Liga, d Datum
    match: z.object({ h: Text, a: Text, s: Text, l: Text, d: Text }),
    // n Name
    club: z.object({ n: Text }),
    // n Name, l Liga, as Verband, g Gruppe, se Saison, ls Liga Kürzel
    team: z.object({ n: Text, l: Text, as: Text, g: Text, se: Text, ls: Text })
} as const;

export type ShareQuery = Record<string, string | undefined>;

/** Prüft die Query einer Share Seite. Unbekannte Felder fallen weg, zu lange oder doppelte Werte sind ein Fehler. */
export function parseShareQuery(kind: ShareKind, query: unknown): ShareQuery | null {
    const parsed = QUERY_SCHEMAS[kind].safeParse(query);

    return parsed.success ? (parsed.data as ShareQuery) : null;
}

function pathFor(kind: ShareKind, id: string, query: ShareQuery): string {
    const encoded = encodeURIComponent(id);

    if (kind === "player") return `player/${encoded}`;
    if (kind === "match") return `match/${encoded}`;
    if (kind === "club") return `club/${encoded}`;

    // Die Mannschaftsseite der App braucht den Liga Zusammenhang, um zu laden.
    const params = [
        ["association", query.as],
        ["groupId", query.g],
        ["season", query.se],
        ["leagueSlug", query.ls],
        ["teamName", query.n],
        ["leagueTitle", query.l]
    ]
        .filter((entry): entry is [string, string] => Boolean(entry[1]))
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`);

    return `team/${encoded}${params.length > 0 ? `?${params.join("&")}` : ""}`;
}

/**
 * Der Link "In der App öffnen". Android bekommt einen Intent Link, der ohne installierte App zum Store fällt, alles
 * andere das Schema der App.
 */
export function buildOpenLink(kind: ShareKind, id: string, query: ShareQuery, userAgent: string | undefined): string {
    const path = pathFor(kind, id, query);

    if (userAgent && /android/i.test(userAgent)) {
        const fallback = encodeURIComponent(config.share.playStoreUrl);

        return `intent://${path}#Intent;scheme=${config.share.appScheme};package=${config.share.appPackage};S.browser_fallback_url=${fallback};end`;
    }

    return `${config.share.appScheme}://${path}`;
}

type Content = { title: string; lines: string[]; description: string };

function present(values: (string | undefined)[]): string[] {
    return values.filter((value): value is string => Boolean(value));
}

function contentFor(kind: ShareKind, query: ShareQuery): Content {
    if (kind === "player") {
        const title = query.n || "Spielerprofil";
        const lines = present([query.c, query.r ? `TTR ${query.r}` : undefined]);

        return { title, lines, description: lines.join(" · ") || "Spielerprofil in MyTTR Tracker" };
    }

    if (kind === "match") {
        const title = query.h && query.a ? `${query.h} gegen ${query.a}` : "Begegnung";
        const lines = present([query.s ? `Stand ${query.s}` : undefined, query.l, query.d]);

        return { title, lines, description: lines.join(" · ") || "Begegnung in MyTTR Tracker" };
    }

    if (kind === "club") {
        return { title: query.n || "Verein", lines: [], description: "Verein in MyTTR Tracker" };
    }

    const lines = present([query.l]);

    return { title: query.n || "Mannschaft", lines, description: lines.join(" · ") || "Mannschaft in MyTTR Tracker" };
}

/** Die ganze Seite eines geteilten Links. */
export function renderSharePage(kind: ShareKind, id: string, query: ShareQuery, userAgent: string | undefined): string {
    const content = contentFor(kind, query);
    const open = buildOpenLink(kind, id, query, userAgent);
    const pageTitle = `${content.title} | MyTTR Tracker`;
    const lines = content.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("\n");

    const head = [
        `<meta property="og:title" content="${escapeHtml(pageTitle)}">`,
        `<meta property="og:description" content="${escapeHtml(content.description)}">`,
        `<meta property="og:type" content="website">`,
        `<meta property="og:site_name" content="MyTTR Tracker">`
    ].join("\n");

    return renderPage({
        title: pageTitle,
        head,
        body: `<h1>${escapeHtml(content.title)}</h1>
${lines}
<p>
<a class="button" href="${escapeHtml(open)}">In der App öffnen</a>
<a class="button secondary" href="${escapeHtml(config.share.playStoreUrl)}">App laden</a>
</p>
<p class="note">Inoffizielle App, nicht verbunden mit myTischtennis GmbH oder dem DTTB. Die Angaben stammen aus dem
geteilten Link, ohne Gewähr.</p>`
    });
}

export function renderInvalidSharePage(): string {
    return renderPage({
        title: "Ungültiger Link | MyTTR Tracker",
        body: `<h1>Ungültiger Link</h1>
<p>Dieser Link ist unvollständig oder beschädigt. Bitte lass ihn dir noch einmal schicken.</p>
<p><a class="button secondary" href="${escapeHtml(config.share.playStoreUrl)}">App laden</a></p>`
    });
}
