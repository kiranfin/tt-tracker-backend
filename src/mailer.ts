import nodemailer, { type Transporter } from "nodemailer";
import { config } from "./config.js";

export class MailNotConfiguredError extends Error {
    constructor() {
        super("Mail transport is not configured");
        this.name = "MailNotConfiguredError";
    }
}

let cachedTransporter: Transporter | null = null;
let cachedFrom: string | null = null;

export type MailError = {
    code: string | null;
    responseCode: number | null;
    message: string;
};

export type MailStatus = {
    configured: boolean;
    lastCheckAt: string | null;
    lastOk: boolean | null;
    lastError: MailError | null;
};

let lastCheckAt: string | null = null;
let lastOk: boolean | null = null;
let lastError: MailError | null = null;

export function isMailConfigured() {
    try {
        getMailConfig();
        return true;
    } catch {
        return false;
    }
}

export function getMailStatus(): MailStatus {
    return { configured: isMailConfigured(), lastCheckAt, lastOk, lastError };
}

/**
 * Short description without credentials. 535 almost always means a wrong password or SMTP access that is
 * switched off in the mailbox settings (web.de/GMX).
 */
export function describeMailError(error: unknown): MailError {
    if (error instanceof MailNotConfiguredError) {
        return { code: "NOT_CONFIGURED", responseCode: null, message: "SMTP_HOST, SMTP_USER or SMTP_PASS missing" };
    }

    const details = (error ?? {}) as { code?: unknown; responseCode?: unknown; response?: unknown; message?: unknown };
    const responseCode = typeof details.responseCode === "number" ? details.responseCode : null;
    const rawDetail = [details.response, details.message].find((value) => typeof value === "string");
    const raw = (typeof rawDetail === "string" ? rawDetail : "unknown error").slice(0, 200);
    const hint =
        responseCode === 535
            ? " (SMTP login rejected: check SMTP_PASS and, for web.de/GMX, enable POP3/IMAP/SMTP access in the mailbox settings)"
            : "";

    return {
        code: typeof details.code === "string" ? details.code : null,
        responseCode,
        message: raw + hint
    };
}

function recordMailResult(error: unknown) {
    lastCheckAt = new Date().toISOString();
    lastOk = error === null;
    lastError = error === null ? null : describeMailError(error);
}

/** Checks connection and login at the SMTP server without sending anything. Never throws. */
export async function verifyMailTransport(): Promise<MailStatus> {
    try {
        const { transporter } = getTransporter();
        await transporter.verify();
        recordMailResult(null);
    } catch (error) {
        recordMailResult(error);
    }

    return getMailStatus();
}

function getMailConfig() {
    const host = process.env.SMTP_HOST;
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const from = process.env.TTTRACKER_MAIL_FROM ?? user;

    if (!host || !user || !pass || !from) {
        throw new MailNotConfiguredError();
    }

    const port = Number(process.env.SMTP_PORT ?? 587);
    // Port 465 = implicit TLS. Everything else uses STARTTLS (secure=false),
    // unless SMTP_SECURE explicitly overrides it.
    const secure =
        process.env.SMTP_SECURE !== undefined
            ? process.env.SMTP_SECURE === "true"
            : port === 465;

    return { host, port, secure, user, pass, from };
}

function getTransporter(): { transporter: Transporter; from: string } {
    if (cachedTransporter && cachedFrom) {
        return { transporter: cachedTransporter, from: cachedFrom };
    }

    const config = getMailConfig();

    cachedTransporter = nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: {
            user: config.user,
            pass: config.pass
        }
    });
    cachedFrom = config.from;

    return { transporter: cachedTransporter, from: cachedFrom };
}

function buildResetLink(rawToken: string) {
    const base = process.env.TTTRACKER_RESET_URL_BASE ?? "";
    const separator = base.includes("?") ? "&" : "?";

    return `${base}${separator}token=${encodeURIComponent(rawToken)}`;
}

async function sendMail(params: {
    to: string;
    subject: string;
    html: string;
    text: string;
}) {
    try {
        const { transporter, from } = getTransporter();

        await transporter.sendMail({
            from,
            to: params.to,
            subject: params.subject,
            html: params.html,
            text: params.text
        });
        recordMailResult(null);
    } catch (error) {
        recordMailResult(error);
        throw error;
    }
}

function escapeHtml(value: string) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Message to the operator (TTTRACKER_ALERT_EMAIL), e.g. when myTischtennis changes the format.
 * Throws MailNotConfiguredError if no address or no SMTP is configured.
 */
export async function sendAlertEmail(subject: string, text: string): Promise<void> {
    const to = config.canary.alertEmail;

    if (!to) {
        throw new MailNotConfiguredError();
    }

    await sendMail({
        to,
        subject,
        text,
        html: `<pre style="font-family:monospace;font-size:13px;white-space:pre-wrap">${escapeHtml(text)}</pre>`
    });
}

export async function sendPasswordResetEmail(
    toEmail: string,
    rawToken: string
): Promise<void> {
    const link = buildResetLink(rawToken);

    const text = [
        "Hallo,",
        "",
        "du hast das Zurücksetzen deines TT-Tracker-Passworts angefordert.",
        "Öffne den folgenden Link, um ein neues Passwort zu setzen:",
        "",
        link,
        "",
        "Falls sich der Link nicht öffnen lässt (z.B. weil du die E-Mail nicht",
        "auf dem Handy hast), gib diesen Code in der App unter \"Ich habe schon",
        "einen Code/Link\" ein:",
        "",
        rawToken,
        "",
        "Der Link/Code ist 1 Stunde gültig und kann nur einmal verwendet werden.",
        "Wenn du das nicht warst, kannst du diese E-Mail ignorieren.",
        "",
        "Dein TT-Tracker",
        "",
        "-----------------------------------------",
        "",
        "Hi,",
        "",
        "you requested to reset your TT-Tracker password.",
        "Open the following link to set a new password:",
        "",
        link,
        "",
        "If the link doesn't open (e.g. because you don't have this email on",
        "your phone), enter this code in the app under \"I already have a",
        "code/link\":",
        "",
        rawToken,
        "",
        "The link/code is valid for 1 hour and can only be used once.",
        "If this wasn't you, you can ignore this email.",
        "",
        "Your TT-Tracker"
    ].join("\n");

    const html = [
        "<p>Hallo,</p>",
        "<p>du hast das Zurücksetzen deines TT-Tracker-Passworts angefordert.",
        " Klicke auf den folgenden Link, um ein neues Passwort zu setzen:</p>",
        `<p><a href="${link}">Passwort zurücksetzen</a></p>`,
        "<p>Falls sich der Link nicht öffnen lässt (z.B. weil du die E-Mail nicht",
        " auf dem Handy hast), gib diesen Code in der App unter",
        " &quot;Ich habe schon einen Code/Link&quot; ein:</p>",
        `<p style="font-family:monospace;font-size:15px;word-break:break-all">${rawToken}</p>`,
        "<p>Der Link/Code ist 1 Stunde gültig und kann nur einmal verwendet werden.",
        " Wenn du das nicht warst, kannst du diese E-Mail ignorieren.</p>",
        "<p>Dein TT-Tracker</p>",
        "<hr style=\"border:none;border-top:1px solid #ddd;margin:20px 0\" />",
        "<p>Hi,</p>",
        "<p>you requested to reset your TT-Tracker password.",
        " Click the following link to set a new password:</p>",
        `<p><a href="${link}">Reset password</a></p>`,
        "<p>If the link doesn't open (e.g. because you don't have this email",
        " on your phone), enter this code in the app under",
        " &quot;I already have a code/link&quot;:</p>",
        `<p style="font-family:monospace;font-size:15px;word-break:break-all">${rawToken}</p>`,
        "<p>The link/code is valid for 1 hour and can only be used once.",
        " If this wasn't you, you can ignore this email.</p>",
        "<p>Your TT-Tracker</p>"
    ].join("");

    await sendMail({
        to: toEmail,
        subject: "TT-Tracker: Passwort zurücksetzen / Reset password",
        html,
        text
    });
}
