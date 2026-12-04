import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { escapeHtml, renderPage } from "../pages/html.js";
import {
    parseShareQuery,
    renderInvalidSharePage,
    renderSharePage,
    ShareIdSchema,
    type ShareKind
} from "../pages/share.js";

// Öffentliche HTML Seiten (kein Login, keine Daten von myTischtennis).

function deleteAccountPage() {
    const email = config.contact.email;
    const contact = email
        ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
        : "[E-MAIL]";

    return renderPage({
        title: "Konto löschen | MyTTR Tracker",
        body: `<h1>Konto in MyTTR Tracker löschen</h1>
<p>Das Konto ist freiwillig. Du kannst es jederzeit selbst in der App löschen.</p>
<h2>So geht es</h2>
<ol>
<li>App öffnen und unten auf <strong>Einstellungen</strong> tippen.</li>
<li>Im Bereich <strong>Konto</strong> auf dein Konto tippen und <strong>Konto löschen</strong> wählen.</li>
<li>Passwort eingeben und mit <strong>Endgültig löschen</strong> bestätigen.</li>
</ol>
<h2>Was gelöscht wird</h2>
<ul>
<li>Benutzername, Passwort (als Hash) und die E-Mail Adresse, falls angegeben.</li>
<li>Alle Freigaben, die du gegeben oder erhalten hast.</li>
<li>Der hochgeladene Stand von TTR und Verlauf, falls du geteilt hast.</li>
<li>Offene Links zum Zurücksetzen des Passworts.</li>
</ul>
<p>Das Löschen kann nicht rückgängig gemacht werden. Daten auf deinem Gerät (Profil, Favoriten, Einstellungen)
bleiben dort, bis du die App löschst oder zurücksetzt. Dein Login bei myTischtennis gehört nicht zum Konto und liegt
nur auf deinem Gerät.</p>
<h2>Kein Zugriff auf die App?</h2>
<p>Schreib eine E-Mail an ${contact}, vom Benutzernamen und ggf. der E-Mail Adresse des Kontos aus.</p>
<p class="note">Inoffizielle App, nicht verbunden mit myTischtennis GmbH oder dem DTTB.</p>`
    });
}

// Pfad Kürzel der Share Seiten: p Spieler, m Spiel, c Verein, t Mannschaft.
const SHARE_PATHS: { path: string; kind: ShareKind }[] = [
    { path: "/s/p/:id", kind: "player" },
    { path: "/s/m/:id", kind: "match" },
    { path: "/s/c/:id", kind: "club" },
    { path: "/s/t/:id", kind: "team" }
];

export async function pageRoutes(app: FastifyInstance) {
    app.get("/account/delete", async (_request, reply) => {
        return reply.type("text/html; charset=utf-8").send(deleteAccountPage());
    });

    for (const { path, kind } of SHARE_PATHS) {
        app.get(path, async (request, reply) => {
            const id = ShareIdSchema.safeParse((request.params as { id?: string }).id);
            const query = parseShareQuery(kind, request.query);

            if (!id.success || !query) {
                return reply.code(400).type("text/html; charset=utf-8").send(renderInvalidSharePage());
            }

            return reply
                .type("text/html; charset=utf-8")
                .send(renderSharePage(kind, id.data, query, request.headers["user-agent"]));
        });
    }
}
