// Small template for public HTML pages of the backend (delete account, later share pages). Everything that
// comes from outside runs through escapeHtml.

export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

const STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.5;
  background: #f5f6f8; color: #14171c; }
main { max-width: 640px; margin: 0 auto; padding: 32px 20px 48px; }
h1 { font-size: 1.5rem; margin: 0 0 16px; }
h2 { font-size: 1.1rem; margin: 28px 0 8px; }
p, li { font-size: 1rem; }
a.button { display: inline-block; padding: 12px 20px; border-radius: 12px; background: #2563eb; color: #fff;
  text-decoration: none; font-weight: 600; margin: 8px 8px 8px 0; }
a.button.secondary { background: transparent; color: inherit; border: 1px solid currentColor; }
small, .note { color: #5b6370; font-size: 0.875rem; }
@media (prefers-color-scheme: dark) {
  body { background: #101216; color: #eceff4; }
  small, .note { color: #9aa3b2; }
}
`;

export type PageOptions = {
    title: string;
    // Finished HTML, the caller must handle everything variable with escapeHtml itself.
    body: string;
    // Additional tags in the head, e.g. Open Graph.
    head?: string;
    lang?: string;
};

export function renderPage({ title, body, head = "", lang = "de" }: PageOptions): string {
    return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
${head}
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}
