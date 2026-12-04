const sqlite3 = require("sqlite3");

const isTestEnv = process.env.NODE_ENV === "test" || process.env.JEST_WORKER_ID !== undefined;
const dbPath = isTestEnv ? ":memory:" : "./schedulite.db";

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) console.error(err.message);
    if (!isTestEnv) {
        console.log("Connected to the SQLite database.");
    }
});

// Default AI categories and assigned colours
const DEFAULT_EMAIL_CATEGORIES = [
    { category_key: "deadlines", label: "Deadlines & Assessments", description: "Coursework, exams, urgent submissions", colour: "#d50000" },
    { category_key: "meetings", label: "Meetings & Lectures", description: "Supervisor syncs, classes, appointments", colour: "#8e24aa" },
    { category_key: "deliveries", label: "Package Deliveries", description: "Courier tracking, Amazon, postal parcels", colour: "#33b679" },
    { category_key: "events", label: "General Events", description: "Webinars, society events, reservations", colour: "#4285f4" },
    { category_key: "admin", label: "Admin & Reminders", description: "Bills, confirmations, low-priority reminders", colour: "#616161" }
];

const emailCategoriesCache = [...DEFAULT_EMAIL_CATEGORIES];

// Default weekly planner rules pre-populated for first-time use (editable in UI)
const DEFAULT_WEEK_PLANNER_PREFERENCES = [
    "- School work, coursework, labs, and revision: schedule at Bill Bryson Library.",
    "- Software Engineering school work (e.g. COMP2281 / Software Engineering project): schedule at home.",
    "- Gym: 1 hour sessions (3-4x per week), off-peak only. Prefer arriving around 21:00-22:00 (arrival time, not leave time), or early morning (06:30-08:00) if late evening is busy.",
    "- Practical weekly routines: fit in grocery shopping (~1 hr, off-peak) and light meal prep / life admin around university lectures.",
    "- Leave at least 15-30 minutes travel/buffer between lectures, library, home, and gym, and never double-book over existing Google Calendar events."
].join("\n");

function refreshEmailCategoriesCache(callback) {
    db.all(`SELECT category_key, label, description, colour FROM email_categories ORDER BY rowid ASC`, [], (err, rows) => {
        if (!err && Array.isArray(rows)) {
            emailCategoriesCache.splice(0, emailCategoriesCache.length, ...rows);
        }
        if (typeof callback === "function") {
            callback(err, emailCategoriesCache);
        }
    });
}

function getEmailCategoriesCache() {
    return emailCategoriesCache;
}

// Accepts "#rrggbb" or "" (no colour); anything else is treated as no colour
function normaliseDayTaskColour(value) {
    const str = typeof value === "string" ? value.trim() : "";
    return /^#[0-9A-Fa-f]{6}$/.test(str) ? str.toLowerCase() : "";
}

function formatDayTask(row) {
    if (!row) return null;
    return {
        id: row.id,
        title: row.title,
        description: row.description || "",
        completed: Boolean(row.completed),
        pinned: Boolean(row.pinned),
        colour: row.colour || "",
        created_at: row.created_at
    };
}

function initDatabase({ onGoogleTokensReady, onAutoSyncSettingLoaded, onPlannerSettingsReady, onPushReady } = {}) {
    db.serialize(() => {
        db.run(`CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            description TEXT,
            priority TEXT,
            deadline TEXT,
            start_time TEXT,
            duration TEXT,
            colour TEXT,
            google_event_id TEXT
        )`, () => {
            // Ensure existing databases have start_time and colour columns
            db.run(`ALTER TABLE tasks ADD COLUMN start_time TEXT`, () => {});
            db.run(`ALTER TABLE tasks ADD COLUMN colour TEXT`, () => {});
        });

        // Table to store encrypted Google OAuth tokens (single-row store, id = 1)
        db.run(`CREATE TABLE IF NOT EXISTS google_tokens (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            encrypted_tokens TEXT NOT NULL,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) {
                console.error("Error creating google_tokens table:", err.message);
            } else if (typeof onGoogleTokensReady === "function") {
                onGoogleTokensReady();
            }
        });

        // Table to track processed emails and prevent duplicate task scheduling
        db.run(`CREATE TABLE IF NOT EXISTS processed_emails (
            email_id TEXT PRIMARY KEY,
            thread_id TEXT,
            subject TEXT,
            sender TEXT,
            received_at TEXT,
            task_id INTEGER,
            is_event INTEGER DEFAULT 0,
            processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        // Ensure tasks table has source_email_id, week planner, and overdue push columns
        db.run(`ALTER TABLE tasks ADD COLUMN source_email_id TEXT`, () => {});
        db.run(`ALTER TABLE tasks ADD COLUMN is_planner_task INTEGER DEFAULT 0`, () => {});
        db.run(`ALTER TABLE tasks ADD COLUMN planner_week_key TEXT DEFAULT ''`, () => {});
        db.run(`ALTER TABLE tasks ADD COLUMN overdue_notified_at TEXT DEFAULT ''`, () => {});
        db.run(`ALTER TABLE tasks ADD COLUMN overdue_snoozed_until TEXT DEFAULT ''`, () => {});

        // Table for Quick Tasks (general checklist notepad)
        db.run(`CREATE TABLE IF NOT EXISTS day_tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            description TEXT DEFAULT '',
            completed INTEGER DEFAULT 0,
            pinned INTEGER DEFAULT 0,
            colour TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, () => {
            // Ensure existing databases have the pinned and colour columns
            db.run(`ALTER TABLE day_tasks ADD COLUMN pinned INTEGER DEFAULT 0`, () => {});
            db.run(`ALTER TABLE day_tasks ADD COLUMN colour TEXT DEFAULT ''`, () => {});
        });

        // Table for application settings (e.g. email auto sync interval)
        db.run(`CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )`, () => {
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('email_auto_sync_interval', '15')`, () => {
                db.get(`SELECT value FROM app_settings WHERE key = 'email_auto_sync_interval'`, [], (err, row) => {
                    const mins = !err && row && row.value ? Number(row.value) : 15;
                    if (typeof onAutoSyncSettingLoaded === "function") {
                        onAutoSyncSettingLoaded(mins);
                    }
                });
            });
            db.run(
                `INSERT OR IGNORE INTO app_settings (key, value) VALUES ('week_planner_preferences', ?)`,
                [DEFAULT_WEEK_PLANNER_PREFERENCES]
            );
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('week_planner_auto_enabled', '1')`);
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('week_planner_auto_day', '0')`);
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('week_planner_auto_time', '20:00')`);
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('week_planner_last_auto_week', '')`);
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('overdue_push_repeat_hours', '24')`);
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('overdue_push_grace_minutes', '5')`);
            db.run(`INSERT OR IGNORE INTO app_settings (key, value) VALUES ('week_planner_last_auto_run_at', '')`, () => {
                if (typeof onPlannerSettingsReady === "function") {
                    onPlannerSettingsReady();
                }
            });
        });

        // Table for mobile Home Screen PWA Web Push subscriptions
        db.run(`CREATE TABLE IF NOT EXISTS push_subscriptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            endpoint TEXT UNIQUE NOT NULL,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            is_mobile_pwa INTEGER DEFAULT 1,
            device_label TEXT DEFAULT '',
            user_agent TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) {
                console.error("Error creating push_subscriptions table:", err.message);
            } else if (typeof onPushReady === "function") {
                onPushReady();
            }
        });

        // Table for customisable email AI categories and assigned colours
        db.run(`CREATE TABLE IF NOT EXISTS email_categories (
            category_key TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            description TEXT NOT NULL,
            colour TEXT NOT NULL
        )`, () => {
            db.get(`SELECT value FROM app_settings WHERE key = 'email_categories_seeded'`, [], (seedErr, seedRow) => {
                if (!seedErr && seedRow && seedRow.value === "1") {
                    refreshEmailCategoriesCache();
                    return;
                }
                db.get(`SELECT COUNT(*) AS cnt FROM email_categories`, [], (cntErr, cntRow) => {
                    const existingCount = !cntErr && cntRow ? Number(cntRow.cnt) : 0;
                    if (existingCount > 0) {
                        db.run(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_categories_seeded', '1')`, () => {
                            refreshEmailCategoriesCache();
                        });
                        return;
                    }
                    const stmt = db.prepare(`INSERT OR IGNORE INTO email_categories (category_key, label, description, colour) VALUES (?, ?, ?, ?)`);
                    for (const cat of DEFAULT_EMAIL_CATEGORIES) {
                        stmt.run([cat.category_key, cat.label, cat.description, cat.colour]);
                    }
                    stmt.finalize(() => {
                        db.run(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('email_categories_seeded', '1')`, () => {
                            refreshEmailCategoriesCache();
                        });
                    });
                });
            });
        });
    });
}

module.exports = {
    db,
    isTestEnv,
    DEFAULT_EMAIL_CATEGORIES,
    DEFAULT_WEEK_PLANNER_PREFERENCES,
    emailCategoriesCache,
    getEmailCategoriesCache,
    refreshEmailCategoriesCache,
    normaliseDayTaskColour,
    formatDayTask,
    initDatabase
};
