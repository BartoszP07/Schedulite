const express = require("express");
const {
    db,
    DEFAULT_EMAIL_CATEGORIES,
    getEmailCategoriesCache,
    refreshEmailCategoriesCache
} = require("../db");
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

const HEX_COLOUR_RE = /^#[0-9A-Fa-f]{6}$/;

function dbAllAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
        });
    });
}

function dbRunAsync(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ changes: this.changes, lastID: this.lastID });
        });
    });
}

function refreshEmailCategoriesCacheAsync() {
    return new Promise((resolve) => {
        refreshEmailCategoriesCache((_err, rows) => resolve(rows || []));
    });
}

function slugifyCategoryKey(raw, fallbackIndex = 1) {
    const base = String(raw || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 48);
    return base || `rule_${Date.now()}_${fallbackIndex}`;
}

function makeUniqueCategoryKey(baseKey, usedKeys) {
    let candidate = baseKey;
    let suffix = 2;
    while (usedKeys.has(candidate)) {
        candidate = `${baseKey}_${suffix}`;
        suffix += 1;
    }
    usedKeys.add(candidate);
    return candidate;
}

router.get("/api/email-categories", async (req, res) => {
    try {
        const rows = await dbAllAsync(
            `SELECT category_key, label, description, colour FROM email_categories ORDER BY rowid ASC`
        );
        res.json({
            categories: rows,
            autoSyncInterval: getAutoSyncInterval()
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post("/api/email-categories", async (req, res) => {
    try {
        const { label, description = "", colour = "#4285f4", category_key } = req.body || {};
        const trimmedLabel = typeof label === "string" ? label.trim().slice(0, 80) : "";
        if (!trimmedLabel) {
            return res.status(400).json({ error: "Category label is required." });
        }
        const trimmedColour = typeof colour === "string" ? colour.trim().toLowerCase() : "#4285f4";
        if (!HEX_COLOUR_RE.test(trimmedColour)) {
            return res.status(400).json({ error: "Colour must be a valid 6-digit hex code." });
        }
        const trimmedDesc = typeof description === "string" ? description.trim().slice(0, 240) : "";

        const existingRows = await dbAllAsync(`SELECT category_key FROM email_categories`);
        const usedKeys = new Set(existingRows.map((r) => r.category_key));
        const baseKey = slugifyCategoryKey(category_key || trimmedLabel, existingRows.length + 1);
        const finalKey = makeUniqueCategoryKey(baseKey, usedKeys);

        await dbRunAsync(
            `INSERT INTO email_categories (category_key, label, description, colour) VALUES (?, ?, ?, ?)`,
            [finalKey, trimmedLabel, trimmedDesc, trimmedColour]
        );
        await dbRunAsync(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_categories_seeded', '1')`);
        const categories = await refreshEmailCategoriesCacheAsync();

        res.status(201).json({
            success: true,
            category: {
                category_key: finalKey,
                label: trimmedLabel,
                description: trimmedDesc,
                colour: trimmedColour
            },
            categories
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.delete("/api/email-categories/:key", async (req, res) => {
    try {
        const key = String(req.params.key || "").trim();
        if (!key) {
            return res.status(400).json({ error: "Category key is required." });
        }
        const result = await dbRunAsync(`DELETE FROM email_categories WHERE category_key = ?`, [key]);
        if (result.changes === 0) {
            return res.status(404).json({ error: "Category rule not found." });
        }
        await dbRunAsync(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_categories_seeded', '1')`);
        const categories = await refreshEmailCategoriesCacheAsync();
        res.json({
            success: true,
            deletedKey: key,
            categories
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post("/api/email-categories/reset", async (req, res) => {
    try {
        await dbRunAsync(`DELETE FROM email_categories`);
        for (const cat of DEFAULT_EMAIL_CATEGORIES) {
            await dbRunAsync(
                `INSERT INTO email_categories (category_key, label, description, colour) VALUES (?, ?, ?, ?)`,
                [cat.category_key, cat.label, cat.description, cat.colour]
            );
        }
        await dbRunAsync(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_categories_seeded', '1')`);
        const categories = await refreshEmailCategoriesCacheAsync();
        res.json({
            success: true,
            categories,
            autoSyncInterval: getAutoSyncInterval()
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.put("/api/email-categories", async (req, res) => {
    try {
        const { categories, autoSyncInterval, replace } = req.body || {};

        if (Array.isArray(categories)) {
            if (replace === true) {
                const usedKeys = new Set();
                const normalised = [];
                for (let i = 0; i < categories.length; i += 1) {
                    const cat = categories[i] || {};
                    const trimmedLabel = typeof cat.label === "string" ? cat.label.trim().slice(0, 80) : "";
                    if (!trimmedLabel) {
                        return res.status(400).json({ error: "Every colour rule must have a name." });
                    }
                    const trimmedDesc = typeof cat.description === "string" ? cat.description.trim().slice(0, 240) : "";
                    const rawColour = typeof cat.colour === "string" ? cat.colour.trim().toLowerCase() : "#4285f4";
                    const finalColour = HEX_COLOUR_RE.test(rawColour) ? rawColour : "#4285f4";
                    const baseKey = slugifyCategoryKey(cat.category_key || trimmedLabel, i + 1);
                    const finalKey = makeUniqueCategoryKey(baseKey, usedKeys);
                    normalised.push({
                        category_key: finalKey,
                        label: trimmedLabel,
                        description: trimmedDesc,
                        colour: finalColour
                    });
                }

                await dbRunAsync(`DELETE FROM email_categories`);
                for (const cat of normalised) {
                    await dbRunAsync(
                        `INSERT INTO email_categories (category_key, label, description, colour) VALUES (?, ?, ?, ?)`,
                        [cat.category_key, cat.label, cat.description, cat.colour]
                    );
                }
                await dbRunAsync(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_categories_seeded', '1')`);
            } else {
                const existingRows = await dbAllAsync(`SELECT category_key FROM email_categories`);
                const existingKeys = new Set(existingRows.map((r) => r.category_key));

                for (let i = 0; i < categories.length; i += 1) {
                    const cat = categories[i] || {};
                    const rawColour = typeof cat.colour === "string" ? cat.colour.trim().toLowerCase() : "";
                    const hasValidColour = HEX_COLOUR_RE.test(rawColour);

                    if (cat.category_key && existingKeys.has(cat.category_key)) {
                        const updates = [];
                        const params = [];
                        if (hasValidColour) {
                            updates.push("colour = ?");
                            params.push(rawColour);
                        }
                        if (typeof cat.label === "string" && cat.label.trim()) {
                            updates.push("label = ?");
                            params.push(cat.label.trim().slice(0, 80));
                        }
                        if (typeof cat.description === "string") {
                            updates.push("description = ?");
                            params.push(cat.description.trim().slice(0, 240));
                        }
                        if (updates.length > 0) {
                            params.push(cat.category_key);
                            await dbRunAsync(
                                `UPDATE email_categories SET ${updates.join(", ")} WHERE category_key = ?`,
                                params
                            );
                        }
                    } else if (typeof cat.label === "string" && cat.label.trim()) {
                        const baseKey = slugifyCategoryKey(cat.category_key || cat.label, i + 1);
                        const finalKey = makeUniqueCategoryKey(baseKey, existingKeys);
                        const finalColour = hasValidColour ? rawColour : "#4285f4";
                        const trimmedDesc = typeof cat.description === "string" ? cat.description.trim().slice(0, 240) : "";
                        await dbRunAsync(
                            `INSERT INTO email_categories (category_key, label, description, colour) VALUES (?, ?, ?, ?)`,
                            [finalKey, cat.label.trim().slice(0, 80), trimmedDesc, finalColour]
                        );
                    }
                }
            }
            await refreshEmailCategoriesCacheAsync();
        }

        if (autoSyncInterval !== undefined) {
            const interval = Math.max(0, parseInt(autoSyncInterval, 10) || 0);
            await dbRunAsync(
                `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_auto_sync_interval', ?)`,
                [String(interval)]
            );
            updateAutoSyncTimer(interval);
        }

        const freshRows = await dbAllAsync(
            `SELECT category_key, label, description, colour FROM email_categories ORDER BY rowid ASC`
        );
        res.json({
            success: true,
            categories: freshRows,
            autoSyncInterval: getAutoSyncInterval()
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
