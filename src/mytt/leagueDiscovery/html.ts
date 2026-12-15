export function decodeHtmlEntities(value: string): string {
    const namedEntities: Record<string, string> = {
        amp: "&",
        quot: "\"",
        apos: "'",
        lt: "<",
        gt: ">",
        nbsp: " ",
        auml: "ä",
        Auml: "Ä",
        ouml: "ö",
        Ouml: "Ö",
        uuml: "ü",
        Uuml: "Ü",
        szlig: "ß"
    };

    return value
        .replace(/&#(\d+);/g, (_, code: string) =>
            String.fromCharCode(Number.parseInt(code, 10))
        )
        .replace(/&#x([0-9a-fA-F]+);/g, (_, code: string) =>
            String.fromCharCode(Number.parseInt(code, 16))
        )
        .replace(/&([a-zA-Z]+);/g, (match, entity: string) =>
            namedEntities[entity] ?? match
        );
}

export function stripHtml(value: string): string {
    return decodeHtmlEntities(
        value
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
            .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim()
    );
}

export function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export function toClickTtLeagueSlug(name: string): string {
    return name
        .trim()
        .replace(/\s*\/\s*/g, "_--_")
        .replace(/\s+/g, "_");
}
