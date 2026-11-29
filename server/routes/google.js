const express = require("express");
const { db, getEmailCategoriesCache, refreshEmailCategoriesCache } = require("../db");
const {
    oauth2Client,
    getGoogleAuthState,
    saveTokensToDb,
    verifyGoogleTokenHealth
} = require("../googleAuth");
const { syncAllUnsyncedTasks } = require("../googleCalendar");
const {
    syncRecentEmails,
    updateAutoSyncTimer,
    getAutoSyncInterval,
    getIsEmailSyncInProgress
} = require("../emailSync");

const router = express.Router();

// --- Google OAuth Routes ---

router.get("/api/auth/google/status", async (req, res) => {
    const status = await verifyGoogleTokenHealth();
    res.json(status);
});

router.get("/api/auth/google", (req, res) => {
    const forceReauth = req.query.reauth === "1" || req.query.reauth === "true";
    const creds = oauth2Client.credentials || {};
    const scopeStr = String(creds.scope || "");
    const hasGmailScope = scopeStr.includes("gmail.readonly");
    const hasCalendarListScope =
        scopeStr.includes("https://www.googleapis.com/auth/calendar.readonly") ||
        /(^|\s)https:\/\/www\.googleapis\.com\/auth\/calendar(\s|$)/.test(scopeStr);
    const { isGoogleConnected, isGoogleTokenExpired } = getGoogleAuthState();

    // If connected and has all required scopes, redirect back unless forced to re-auth
    if (isGoogleConnected && !isGoogleTokenExpired && hasGmailScope && hasCalendarListScope && !forceReauth) {
        return res.redirect("/");
    }

    const scopes = [
        "https://www.googleapis.com/auth/calendar.events",
        "https://www.googleapis.com/auth/calendar.readonly",
        "https://www.googleapis.com/auth/gmail.readonly"
    ];

    const url = oauth2Client.generateAuthUrl({
        access_type: "offline",
        scope: scopes,
        prompt: "consent"
    });

    res.redirect(url);
});

router.get("/api/auth/google/callback", async (req, res) => {
    const code = req.query.code;

    try {
        const { tokens } = await oauth2Client.getToken(code);
        saveTokensToDb(tokens);
        syncAllUnsyncedTasks();
        res.redirect("/?google=connected");
    } catch (error) {
        console.error("Error exchanging token:", error);
        res.status(500).send("Authentication failed");
    }
});

// --- Gmail Sync Routes ---

router.post("/api/gmail/sync", async (req, res) => {
    try {
        const { daysBack, maxResults, query } = req.body || {};
        const result = await syncRecentEmails({ daysBack, maxResults, query });
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.get("/api/gmail/status", async (req, res) => {
    const health = await verifyGoogleTokenHealth();

    db.get(
        `SELECT COUNT(*) as total_scanned,
                SUM(CASE WHEN is_event = 1 THEN 1 ELSE 0 END) as total_scheduled
         FROM processed_emails`,
        [],
        (err, stats) => {
            res.json({
                connected: health.connected,
                expired: health.expired,
                hasGmailScope: health.hasGmailScope,
                isSyncing: getIsEmailSyncInProgress(),
                stats: stats || { total_scanned: 0, total_scheduled: 0 }
            });
        }
    );
});

router.get("/api/gmail/processed", (req, res) => {
    db.all(`SELECT * FROM processed_emails ORDER BY processed_at DESC LIMIT 30`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// --- Email Categories & Auto-Sync Settings Routes ---

router.get("/api/email-categories", (req, res) => {
    db.all(`SELECT category_key, label, description, colour FROM email_categories`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({
            categories: rows && rows.length > 0 ? rows : getEmailCategoriesCache(),
            autoSyncInterval: getAutoSyncInterval()
        });
    });
});

router.put("/api/email-categories", (req, res) => {
    const { categories, autoSyncInterval } = req.body || {};

    if (Array.isArray(categories)) {
        const updateStmt = db.prepare(`UPDATE email_categories SET colour = ? WHERE category_key = ?`);
        for (const cat of categories) {
            if (cat.category_key && typeof cat.colour === "string" && /^#[0-9A-Fa-f]{6}$/.test(cat.colour.trim())) {
                updateStmt.run([cat.colour.trim().toLowerCase(), cat.category_key]);
            }
        }
        updateStmt.finalize(() => {
            refreshEmailCategoriesCache();
        });
    }

    if (autoSyncInterval !== undefined) {
        const interval = Math.max(0, parseInt(autoSyncInterval, 10) || 0);
        db.run(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_auto_sync_interval', ?)`, [String(interval)], () => {
            updateAutoSyncTimer(interval);
        });
    }

    setTimeout(() => {
        db.all(`SELECT category_key, label, description, colour FROM email_categories`, [], (err, rows) => {
            res.json({
                success: true,
                categories: rows && rows.length > 0 ? rows : getEmailCategoriesCache(),
                autoSyncInterval: getAutoSyncInterval()
            });
        });
    }, 40);
});

module.exports = router;
