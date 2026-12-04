import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { escapeHtml, renderPage } from "../pages/html.js";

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

export async function pageRoutes(app: FastifyInstance) {
    app.get("/account/delete", async (_request, reply) => {
        return reply.type("text/html; charset=utf-8").send(deleteAccountPage());
    });
}
