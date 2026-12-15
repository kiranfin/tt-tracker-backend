#!/usr/bin/env node
// Ergänzt fehlende Datenbank Passwörter in .env (je 32 Byte hex) und überschreibt nie einen vorhandenen Wert.
// Aufruf: node scripts/setup-env.mjs
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env");
const KEYS = ["POSTGRES_PASSWORD", "DB_OWNER_PASSWORD", "DB_APP_PASSWORD"];

let content = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";

const hasValue = (key) => new RegExp(`^\\s*${key}\\s*=\\s*\\S`, "m").test(content);
const added = [];

for (const key of KEYS) {
    if (hasValue(key)) {
        continue;
    }

    // Eine leere Zeile "KEY=" wird ersetzt, sonst hängen wir die Zeile an.
    const empty = new RegExp(`^\\s*${key}\\s*=\\s*$`, "m");
    const line = `${key}=${randomBytes(32).toString("hex")}`;

    if (empty.test(content)) {
        content = content.replace(empty, line);
    } else {
        content = `${content}${content === "" || content.endsWith("\n") ? "" : "\n"}${line}\n`;
    }

    added.push(key);
}

if (added.length > 0) {
    writeFileSync(envFile, content, { mode: 0o600 });
}

// Auf Windows ohne Wirkung, unter Linux darf nur der Besitzer die Passwörter lesen.
try {
    chmodSync(envFile, 0o600);
} catch {
    // Datei fehlt nicht (siehe oben), ein Fehler hier ist harmlos.
}

console.log(added.length > 0 ? `In .env ergänzt: ${added.join(", ")}` : "In .env steht schon alles.");
