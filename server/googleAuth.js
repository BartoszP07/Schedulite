const crypto = require("crypto");
const { google } = require("googleapis");
const { db } = require("./db");

// AES-256-GCM helpers for encrypting tokens at rest in SQLite
const ENCRYPTION_KEY = crypto.scryptSync(
    process.env.TOKEN_ENCRYPTION_SECRET || process.env.GOOGLE_CLIENT_SECRET || "schedulite-default-secret",
    "schedulite-oauth-salt",
    32
);

function encryptTokens(tokens) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", ENCRYPTION_KEY, iv);
    const plaintext = JSON.stringify(tokens);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptTokens(payload) {
    const [ivHex, authTagHex, encryptedHex] = payload.split(":");
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(authTagHex, "hex");
    const encryptedText = Buffer.from(encryptedHex, "hex");
    const decipher = crypto.createDecipheriv("aes-256-gcm", ENCRYPTION_KEY, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);
    return JSON.parse(decrypted.toString("utf8"));
}

// Initialize the Google OAuth2 Client and API services
const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
);

const calendar = google.calendar({ version: "v3", auth: oauth2Client });
const gmail = google.gmail({ version: "v1", auth: oauth2Client });

let isGoogleConnected = false;
let isGoogleTokenExpired = false;

function getGoogleAuthState() {
    return {
        isGoogleConnected,
        isGoogleTokenExpired
    };
}

function isGoogleAuthError(error) {
    if (!error) return false;
    const status = Number(error?.code || error?.status || error?.response?.status);
    const errorCode = String(error?.response?.data?.error || "").toLowerCase();
    const message = String(error?.message || error?.response?.data?.error_description || "").toLowerCase();

    return (
        status === 401 ||
        (status === 403 && (message.includes("insufficient") || message.includes("scope") || message.includes("permission"))) ||
        errorCode === "invalid_grant" ||
        errorCode === "invalid_token" ||
        message.includes("invalid_grant") ||
        message.includes("invalid credentials") ||
        message.includes("token has been expired or revoked") ||
        message.includes("no refresh token is set")
    );
}

function markGoogleTokenExpired() {
    isGoogleConnected = false;
    isGoogleTokenExpired = true;
}

function saveTokensToDb(newTokens) {
    // Preserve existing refresh_token if Google only returned a refreshed access_token
    const mergedTokens = {
        ...oauth2Client.credentials,
        ...newTokens
    };
    oauth2Client.setCredentials(mergedTokens);
    isGoogleConnected = true;
    isGoogleTokenExpired = false;

    try {
        const encryptedPayload = encryptTokens(mergedTokens);
        const sql = `INSERT OR REPLACE INTO google_tokens (id, encrypted_tokens, updated_at)
                     VALUES (1, ?, CURRENT_TIMESTAMP)`;
        db.run(sql, [encryptedPayload], (err) => {
            if (err) console.error("Error saving Google tokens to DB:", err.message);
        });
    } catch (error) {
        console.error("Error encrypting Google tokens:", error);
    }
}

async function verifyGoogleTokenHealth() {
    const creds = oauth2Client.credentials || {};
    if (!creds.access_token && !creds.refresh_token) {
        return { connected: false, expired: isGoogleTokenExpired };
    }

    const now = Date.now();
    const isPastExpiry = creds.expiry_date ? creds.expiry_date <= now + 60 * 1000 : false;

    if (isPastExpiry && !creds.refresh_token) {
        markGoogleTokenExpired();
        return { connected: false, expired: true };
    }

    if (isPastExpiry || !creds.access_token) {
        try {
            await oauth2Client.getAccessToken();
            isGoogleConnected = true;
            isGoogleTokenExpired = false;
        } catch (error) {
            if (isGoogleAuthError(error)) {
                markGoogleTokenExpired();
            }
        }
    }

    const credsScope = String(creds.scope || "");
    const hasGmailScope = credsScope.includes("gmail.readonly");
    const hasCalendarListScope =
        credsScope.includes("https://www.googleapis.com/auth/calendar.readonly") ||
        /(^|\s)https:\/\/www\.googleapis\.com\/auth\/calendar(\s|$)/.test(credsScope);

    return {
        connected: isGoogleConnected && !isGoogleTokenExpired,
        expired: isGoogleTokenExpired,
        hasGmailScope,
        hasCalendarListScope
    };
}

function loadSavedTokensFromDb(onConnected) {
    db.get(`SELECT encrypted_tokens FROM google_tokens WHERE id = 1`, [], async (err, row) => {
        if (err) {
            console.error("Error reading Google tokens from DB:", err.message);
            return;
        }
        if (!row || !row.encrypted_tokens) return;

        try {
            const tokens = decryptTokens(row.encrypted_tokens);
            oauth2Client.setCredentials(tokens);
            isGoogleConnected = true;
            isGoogleTokenExpired = false;
            console.log("Loaded saved Google OAuth tokens from database.");
            const health = await verifyGoogleTokenHealth();
            if (health.connected && typeof onConnected === "function") {
                onConnected();
            }
        } catch (error) {
            console.error("Failed to decrypt saved Google tokens:", error.message);
        }
    });
}

// Automatically persist refreshed tokens when googleapis refreshes an expired access_token
oauth2Client.on("tokens", (tokens) => {
    saveTokensToDb(tokens);
});

module.exports = {
    oauth2Client,
    calendar,
    gmail,
    encryptTokens,
    decryptTokens,
    getGoogleAuthState,
    isGoogleAuthError,
    markGoogleTokenExpired,
    saveTokensToDb,
    verifyGoogleTokenHealth,
    loadSavedTokensFromDb
};
