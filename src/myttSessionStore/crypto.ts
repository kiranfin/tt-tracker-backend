import crypto from "node:crypto";

function getSecretKey() {
    const secret = process.env.TTTRACKER_SESSION_SECRET;

    if (!secret || secret.trim().length < 32) {
        throw new Error(
            "TTTRACKER_SESSION_SECRET fehlt oder ist zu kurz. Bitte mindestens 32 Zeichen setzen."
        );
    }

    return crypto.createHash("sha256").update(secret).digest();
}

export function encryptText(plainText: string) {
    const key = getSecretKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

    const encrypted = Buffer.concat([
        cipher.update(plainText, "utf8"),
        cipher.final()
    ]);

    const authTag = cipher.getAuthTag();

    return [
        "v1",
        iv.toString("base64"),
        authTag.toString("base64"),
        encrypted.toString("base64")
    ].join(":");
}

export function decryptText(encryptedText: string) {
    const [version, ivBase64, authTagBase64, encryptedBase64] =
        encryptedText.split(":");

    if (version !== "v1" || !ivBase64 || !authTagBase64 || !encryptedBase64) {
        throw new Error("Ungültiges verschlüsseltes Cookie-Format.");
    }

    const key = getSecretKey();
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(ivBase64, "base64")
    );

    decipher.setAuthTag(Buffer.from(authTagBase64, "base64"));

    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(encryptedBase64, "base64")),
        decipher.final()
    ]);

    return decrypted.toString("utf8");
}
