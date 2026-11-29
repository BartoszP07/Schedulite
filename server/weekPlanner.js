const { GoogleGenAI, Type } = require("@google/genai");
const {
    db,
    isTestEnv,
    DEFAULT_WEEK_PLANNER_PREFERENCES,
    getEmailCategoriesCache
} = require("./db");
const { getGoogleAuthState } = require("./googleAuth");
const {
    listGoogleCalendarEvents,
    syncTaskWithGoogleCalendar,
    deleteGoogleCalendarEvent
} = require("./googleCalendar");

const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY || "test-gemini-key"
});

const ALLOWED_PLANNER_COLOURS = [
    "#4285f4", // Blue
    "#7986cb", // Lavender
    "#8e24aa", // Grape
    "#e67c73", // Flamingo
    "#d50000", // Tomato
    "#f4511e", // Tangerine
    "#f6bf26", // Banana
    "#33b679", // Sage
    "#0b8043", // Basil
    "#616161"  // Graphite
];

const PLANNER_CATEGORY_TO_RULE_KEY = {
    library_study: "deadlines",
    swe_home: "deadlines",
    gym: "events",
    shopping: "admin",
    errand: "admin",
    personal: "events"
};

function loadConfiguredColourRules() {
    return new Promise((resolve) => {
        db.all(`SELECT category_key, label, description, colour FROM email_categories`, [], (err, rows) => {
            if (!err && Array.isArray(rows) && rows.length > 0) {
                resolve(rows);
                return;
            }
            resolve(getEmailCategoriesCache());
        });
    });
}

function formatColourRulesForPrompt(colourRules = []) {
    const list = Array.isArray(colourRules) && colourRules.length > 0
        ? colourRules
        : getEmailCategoriesCache();

    return list
        .map((c) => `- "${c.colour}": ${c.label} (${c.description})`)
        .join("\n");
}

function resolveFallbackColourForCategory(category, colourRules = []) {
    const list = Array.isArray(colourRules) && colourRules.length > 0
        ? colourRules
        : getEmailCategoriesCache();
    const targetKey = PLANNER_CATEGORY_TO_RULE_KEY[category] || "events";
    const matched = list.find((c) => c.category_key === targetKey);
    if (matched && ALLOWED_PLANNER_COLOURS.includes(String(matched.colour || "").toLowerCase())) {
        return matched.colour.toLowerCase();
    }
    return "#4285f4";
}

const WeeklyPlanSchema = {
    type: Type.OBJECT,
    properties: {
        summary: {
            type: Type.STRING,
            description: "Plain 1-2 sentence summary of the planned week (e.g. study blocks, gym sessions, errands)."
        },
        blocks: {
            type: Type.ARRAY,
            description: "Ordered list of newly planned schedule blocks for the target week.",
            items: {
                type: Type.OBJECT,
                properties: {
                    title: {
                        type: Type.STRING,
                        description: "Concise, clear block title (e.g. 'COMP2261 AI Portfolio Study', 'Software Engineering Project', 'Gym Session', 'Grocery Shopping')."
                    },
                    location: {
                        type: Type.STRING,
                        description: "Where this block takes place (e.g. 'Bill Bryson Library', 'Home', 'Gym', 'Supermarket')."
                    },
                    category: {
                        type: Type.STRING,
                        enum: ["library_study", "swe_home", "gym", "shopping", "errand", "personal"],
                        description: "Category of the planned block."
                    },
                    description: {
                        type: Type.STRING,
                        description: "Concise actionable note describing what to do in this block."
                    },
                    priority: {
                        type: Type.STRING,
                        enum: ["High", "Medium", "Low"],
                        description: "Priority level for this block."
                    },
                    date: {
                        type: Type.STRING,
                        description: "Scheduled date in YYYY-MM-DD format within the allowed target week."
                    },
                    start_time: {
                        type: Type.STRING,
                        description: "Start time in 24-hour HH:MM format (for gym, this is the arrival time)."
                    },
                    duration: {
                        type: Type.STRING,
                        description: "Duration in hours as a numeric string (e.g. '1', '1.5', '2')."
                    },
                    colour: {
                        type: Type.STRING,
                        enum: ALLOWED_PLANNER_COLOURS,
                        description: "Hex colour from the allowed Google Calendar palette."
                    }
                },
                required: ["title", "location", "category", "description", "priority", "date", "start_time", "duration", "colour"],
                propertyOrdering: ["title", "location", "category", "description", "priority", "date", "start_time", "duration", "colour"]
            }
        }
    },
    required: ["summary", "blocks"],
    propertyOrdering: ["summary", "blocks"]
};

let isPlanningInProgress = false;
let autoPlannerTimer = null;

const DEFAULT_AUTO_PLAN_CONFIG = {
    enabled: true,
    dayOfWeek: 0, // Sunday
    time: "20:00"
};

function getIsPlanningInProgress() {
    return isPlanningInProgress;
}

function normalizeAutoPlanConfig(input = {}) {
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : DEFAULT_AUTO_PLAN_CONFIG.enabled;
    const rawDay = Number(input.dayOfWeek);
    const dayOfWeek = Number.isInteger(rawDay) && rawDay >= 0 && rawDay <= 6
        ? rawDay
        : DEFAULT_AUTO_PLAN_CONFIG.dayOfWeek;

    const rawTime = typeof input.time === "string" ? input.time.trim() : "";
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime)
        ? rawTime
        : DEFAULT_AUTO_PLAN_CONFIG.time;

    return { enabled, dayOfWeek, time };
}

function getAutoPlanSettings() {
    return new Promise((resolve) => {
        db.all(
            `SELECT key, value FROM app_settings WHERE key IN (
                'week_planner_auto_enabled',
                'week_planner_auto_day',
                'week_planner_auto_time',
                'week_planner_last_auto_week',
                'week_planner_last_auto_run_at'
            )`,
            [],
            (err, rows) => {
                if (err || !Array.isArray(rows)) {
                    resolve({
                        ...DEFAULT_AUTO_PLAN_CONFIG,
                        lastAutoWeekKey: "",
                        lastAutoRunAt: ""
                    });
                    return;
                }

                const map = {};
                for (const row of rows) {
                    map[row.key] = row.value;
                }

                const normalized = normalizeAutoPlanConfig({
                    enabled: map.week_planner_auto_enabled !== undefined
                        ? map.week_planner_auto_enabled === "1" || map.week_planner_auto_enabled === "true"
                        : DEFAULT_AUTO_PLAN_CONFIG.enabled,
                    dayOfWeek: map.week_planner_auto_day !== undefined
                        ? Number(map.week_planner_auto_day)
                        : DEFAULT_AUTO_PLAN_CONFIG.dayOfWeek,
                    time: map.week_planner_auto_time || DEFAULT_AUTO_PLAN_CONFIG.time
                });

                resolve({
                    ...normalized,
                    lastAutoWeekKey: map.week_planner_last_auto_week || "",
                    lastAutoRunAt: map.week_planner_last_auto_run_at || ""
                });
            }
        );
    });
}

function saveAutoPlanSettings(configInput = {}) {
    const normalized = normalizeAutoPlanConfig(configInput);

    return new Promise((resolve, reject) => {
        db.serialize(() => {
            db.run(
                `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('week_planner_auto_enabled', ?)`,
                [normalized.enabled ? "1" : "0"]
            );
            db.run(
                `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('week_planner_auto_day', ?)`,
                [String(normalized.dayOfWeek)]
            );
            db.run(
                `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('week_planner_auto_time', ?)`,
                [normalized.time],
                (err) => {
                    if (err) {
                        reject(err);
                        return;
                    }
                    resolve(normalized);
                }
            );
        });
    });
}

function recordAutoPlanRun(weekKey, runAtIso) {
    return new Promise((resolve, reject) => {
        db.serialize(() => {
            db.run(
                `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('week_planner_last_auto_week', ?)`,
                [String(weekKey || "")]
            );
            db.run(
                `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('week_planner_last_auto_run_at', ?)`,
                [String(runAtIso || "")],
                (err) => {
                    if (err) {
                        reject(err);
                        return;
                    }
                    resolve();
                }
            );
        });
    });
}

function computeNextAutoPlanRun(config, nowDate = new Date()) {
    const normalized = normalizeAutoPlanConfig(config);
    if (!normalized.enabled) return null;

    const [targetHour, targetMinute] = normalized.time.split(":").map(Number);
    const currentDay = nowDate.getDay();
    let daysAhead = (normalized.dayOfWeek - currentDay + 7) % 7;

    const candidate = new Date(
        nowDate.getFullYear(),
        nowDate.getMonth(),
        nowDate.getDate() + daysAhead,
        targetHour,
        targetMinute,
        0,
        0
    );

    if (candidate.getTime() <= nowDate.getTime()) {
        candidate.setDate(candidate.getDate() + 7);
    }

    return candidate;
}

function shouldTriggerAutoPlan(settings, nowDate = new Date()) {
    const normalized = normalizeAutoPlanConfig(settings);
    if (!normalized.enabled) {
        return { shouldRun: false, reason: "disabled" };
    }

    if (nowDate.getDay() !== normalized.dayOfWeek) {
        return { shouldRun: false, reason: "wrong_day" };
    }

    const [targetHour, targetMinute] = normalized.time.split(":").map(Number);
    const targetMinutes = targetHour * 60 + targetMinute;
    const currentMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();

    if (currentMinutes < targetMinutes) {
        return { shouldRun: false, reason: "before_time" };
    }

    const comingWindow = getWeekWindow("coming", nowDate);
    if (settings.lastAutoWeekKey === comingWindow.weekKey) {
        return { shouldRun: false, reason: "already_ran", weekKey: comingWindow.weekKey };
    }

    return { shouldRun: true, weekKey: comingWindow.weekKey };
}

function formatLocalDate(dateObj) {
    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, "0");
    const day = String(dateObj.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function formatLocalTime(dateObj) {
    const hours = String(dateObj.getHours()).padStart(2, "0");
    const minutes = String(dateObj.getMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
}

function addDays(baseDate, offsetDays) {
    const next = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
    next.setDate(next.getDate() + offsetDays);
    return next;
}

function getWeekWindow(weekMode = "coming", nowDate = new Date()) {
    const mode = ["current", "coming", "next7"].includes(weekMode) ? weekMode : "coming";
    const today = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
    const dayOfWeek = today.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat

    let startObj;
    let endObj;
    let effectiveStartObj;

    if (mode === "current") {
        const offsetToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
        startObj = addDays(today, offsetToMonday);
        endObj = addDays(startObj, 6);
        effectiveStartObj = today;
    } else if (mode === "next7") {
        startObj = today;
        endObj = addDays(today, 6);
        effectiveStartObj = today;
    } else {
        // "coming": next Monday through next Sunday
        const daysUntilNextMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
        startObj = addDays(today, daysUntilNextMonday);
        endObj = addDays(startObj, 6);
        effectiveStartObj = startObj;
    }

    const startDate = formatLocalDate(startObj);
    const endDate = formatLocalDate(endObj);
    const effectiveStartDate = formatLocalDate(effectiveStartObj);

    const timeMinObj = new Date(startObj.getFullYear(), startObj.getMonth(), startObj.getDate(), 0, 0, 0, 0);
    const timeMaxObj = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate(), 23, 59, 59, 999);

    const days = [];
    let cursor = new Date(effectiveStartObj.getFullYear(), effectiveStartObj.getMonth(), effectiveStartObj.getDate());
    while (cursor <= endObj) {
        days.push({
            date: formatLocalDate(cursor),
            weekday: cursor.toLocaleDateString("en-GB", { weekday: "long" })
        });
        cursor = addDays(cursor, 1);
    }

    return {
        weekMode: mode,
        startDate,
        endDate,
        effectiveStartDate,
        timeMinIso: timeMinObj.toISOString(),
        timeMaxIso: timeMaxObj.toISOString(),
        weekKey: `${startDate}_${endDate}`,
        days
    };
}

function getSavedPlannerPreferences() {
    return new Promise((resolve) => {
        db.get(
            `SELECT value FROM app_settings WHERE key = 'week_planner_preferences'`,
            [],
            (err, row) => {
                if (err || !row || typeof row.value !== "string" || !row.value.trim()) {
                    resolve(DEFAULT_WEEK_PLANNER_PREFERENCES);
                    return;
                }
                resolve(row.value);
            }
        );
    });
}

function savePlannerPreferences(preferencesText) {
    const cleaned = typeof preferencesText === "string" && preferencesText.trim()
        ? preferencesText.trim()
        : DEFAULT_WEEK_PLANNER_PREFERENCES;

    return new Promise((resolve, reject) => {
        db.run(
            `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('week_planner_preferences', ?)`,
            [cleaned],
            (err) => {
                if (err) {
                    reject(err);
                    return;
                }
                resolve(cleaned);
            }
        );
    });
}

function buildFixedBusyIntervals(calendarEvents = [], localTasks = [], weekWindow) {
    const busyIntervals = [];
    const seenGoogleIds = new Set();

    const plannerTaskIds = new Set(
        localTasks
            .filter((t) => Boolean(t.is_planner_task))
            .map((t) => String(t.id))
    );

    for (const event of calendarEvents) {
        if (!event) continue;

        // Skip previously auto-planned events so rescheduling starts cleanly
        if (event.scheduliteSource === "week-planner") {
            continue;
        }
        if (event.scheduliteTaskId && plannerTaskIds.has(String(event.scheduliteTaskId))) {
            continue;
        }

        if (event.id) {
            seenGoogleIds.add(event.id);
        }

        if (event.isAllDay) {
            busyIntervals.push({
                title: event.summary || "(All-day event)",
                location: event.location || "",
                calendarName: event.calendarName || "",
                date: String(event.start || "").slice(0, 10),
                startLabel: "All day",
                endLabel: "",
                isAllDay: true,
                startMs: null,
                endMs: null
            });
            continue;
        }

        const startMs = Date.parse(event.start);
        const endMs = Date.parse(event.end);
        if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
            continue;
        }

        const startDateObj = new Date(startMs);
        const endDateObj = new Date(endMs);

        busyIntervals.push({
            title: event.summary || "(Busy)",
            location: event.location || "",
            calendarName: event.calendarName || "",
            date: formatLocalDate(startDateObj),
            startLabel: formatLocalTime(startDateObj),
            endLabel: formatLocalTime(endDateObj),
            isAllDay: false,
            startMs,
            endMs
        });
    }

    // Also include local non-planner scheduled tasks in the week window that are not already in Google Calendar
    for (const task of localTasks) {
        if (!task || task.is_planner_task) continue;
        if (task.google_event_id && seenGoogleIds.has(task.google_event_id)) continue;
        if (!task.deadline || task.deadline < weekWindow.startDate || task.deadline > weekWindow.endDate) {
            continue;
        }

        const startTimeStr = task.start_time && /^\d{2}:\d{2}$/.test(task.start_time) ? task.start_time : "09:00";
        const durationHours = Math.max(0.25, parseFloat(task.duration) || 1);
        const startDateObj = new Date(`${task.deadline}T${startTimeStr}:00`);
        if (Number.isNaN(startDateObj.getTime())) continue;

        const startMs = startDateObj.getTime();
        const endMs = startMs + durationHours * 60 * 60 * 1000;
        const endDateObj = new Date(endMs);

        busyIntervals.push({
            title: task.title || "Scheduled Task",
            location: "",
            date: task.deadline,
            startLabel: startTimeStr,
            endLabel: formatLocalTime(endDateObj),
            isAllDay: false,
            startMs,
            endMs
        });
    }

    busyIntervals.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        if (a.isAllDay && !b.isAllDay) return -1;
        if (!a.isAllDay && b.isAllDay) return 1;
        return (a.startMs || 0) - (b.startMs || 0);
    });

    return busyIntervals;
}

function hasTimeOverlap(startMs, endMs, intervals) {
    for (const interval of intervals) {
        if (interval.isAllDay || interval.startMs === null || interval.endMs === null) {
            continue;
        }
        if (startMs < interval.endMs && endMs > interval.startMs) {
            return true;
        }
    }
    return false;
}

function validateAndFilterPlannedBlocks(rawBlocks = [], weekWindow, fixedBusyIntervals = [], nowDate = new Date(), colourRules = []) {
    const validDaySet = new Set(weekWindow.days.map((d) => d.date));
    const accepted = [];
    const acceptedIntervals = [];
    let skippedConflicts = 0;

    const nowMs = nowDate.getTime();

    for (const raw of rawBlocks) {
        if (!raw || typeof raw !== "object") continue;

        const title = String(raw.title || "").trim();
        const date = String(raw.date || "").trim();
        const startTime = String(raw.start_time || "").trim();
        const category = PLANNER_CATEGORY_TO_RULE_KEY[raw.category] ? raw.category : "personal";
        const location = String(raw.location || "").trim();

        if (!title || !validDaySet.has(date) || !/^\d{2}:\d{2}$/.test(startTime)) {
            continue;
        }

        const [hourNum, minNum] = startTime.split(":").map(Number);
        if (hourNum < 0 || hourNum > 23 || minNum < 0 || minNum > 59) {
            continue;
        }

        const parsedDuration = parseFloat(raw.duration);
        const durationHours = !Number.isNaN(parsedDuration) && parsedDuration >= 0.25 && parsedDuration <= 6
            ? Math.round(parsedDuration * 100) / 100
            : 1;

        const startDateObj = new Date(`${date}T${startTime}:00`);
        if (Number.isNaN(startDateObj.getTime())) {
            continue;
        }

        const startMs = startDateObj.getTime();
        const endMs = startMs + durationHours * 60 * 60 * 1000;

        // Avoid scheduling blocks that have already started in the past
        if (startMs < nowMs - 5 * 60 * 1000) {
            skippedConflicts++;
            continue;
        }

        // Prevent overlapping fixed calendar events or other planned blocks
        if (hasTimeOverlap(startMs, endMs, fixedBusyIntervals) || hasTimeOverlap(startMs, endMs, acceptedIntervals)) {
            skippedConflicts++;
            continue;
        }

        const priority = ["High", "Medium", "Low"].includes(raw.priority) ? raw.priority : "Medium";
        const rawColour = String(raw.colour || "").trim().toLowerCase();
        const colour = ALLOWED_PLANNER_COLOURS.includes(rawColour)
            ? rawColour
            : resolveFallbackColourForCategory(category, colourRules);

        const baseDescription = String(raw.description || "").trim();
        const description = location && !baseDescription.toLowerCase().includes(location.toLowerCase())
            ? `Location: ${location}${baseDescription ? ` — ${baseDescription}` : ""}`
            : (baseDescription || (location ? `Location: ${location}` : "Planned block"));

        accepted.push({
            title,
            location,
            category,
            description,
            priority,
            deadline: date,
            start_time: startTime,
            duration: String(durationHours),
            colour
        });

        acceptedIntervals.push({ isAllDay: false, startMs, endMs });
    }

    return { blocks: accepted, skippedConflicts };
}

function buildWeeklyPlannerPrompt({
    weekWindow,
    nowDate,
    fixedBusyIntervals,
    upcomingDeadlines,
    dayTasks,
    preferencesText,
    customInstructions
}) {
    const todayStr = formatLocalDate(nowDate);
    const nowTimeStr = formatLocalTime(nowDate);
    const todayWeekday = nowDate.toLocaleDateString("en-GB", { weekday: "long" });

    const daysListText = weekWindow.days
        .map((d) => `- ${d.date} (${d.weekday})`)
        .join("\n");

    const busyLines = fixedBusyIntervals.length > 0
        ? fixedBusyIntervals.map((item) => {
            const calPart = item.calendarName ? `[${item.calendarName}] ` : "";
            const locPart = item.location ? ` @ ${item.location}` : "";
            const timePart = item.isAllDay ? "All day" : `${item.startLabel}-${item.endLabel}`;
            return `- ${item.date} ${timePart}: ${calPart}${item.title}${locPart}`;
        }).join("\n")
        : "(No fixed Google Calendar events found for this week.)";

    const deadlineLines = upcomingDeadlines.length > 0
        ? upcomingDeadlines.map((t) => {
            const descPart = t.description ? ` — ${t.description}` : "";
            return `- [${t.priority || "Medium"}] ${t.title} (Due ${t.deadline} ${t.start_time || ""})${descPart}`;
        }).join("\n")
        : "(No upcoming scheduled deadlines.)";

    const dayTaskLines = dayTasks.length > 0
        ? dayTasks.map((t) => {
            const pinTag = t.pinned ? "[PINNED] " : "";
            const descPart = t.description ? ` — ${t.description}` : "";
            return `- ${pinTag}${t.title}${descPart}`;
        }).join("\n")
        : "(No uncompleted items in the Tasks checklist.)";

    const extraSection = customInstructions && customInstructions.trim()
        ? customInstructions.trim()
        : "(No extra one-off requests for this week.)";

    return `
Current Local Date & Time: ${todayStr} (${todayWeekday}) ${nowTimeStr}
Target Week Window (${weekWindow.weekMode}): ${weekWindow.startDate} to ${weekWindow.endDate}

Schedulable Days (ONLY schedule blocks on these dates, and NEVER before ${todayStr} ${nowTimeStr}):
${daysListText}

Fixed Busy Calendar Events (DO NOT overlap with any of these):
${busyLines}

Upcoming Deadlines & Fixed Tasks (schedule work sessions ahead of these where relevant):
${deadlineLines}

Uncompleted To-Do Tasks (from user's Tasks list — fit these into the week):
${dayTaskLines}

User's Standing Scheduling Rules & Preferences:
${preferencesText}

Extra Things User Wants Scheduled This Week:
${extraSection}
    `.trim();
}

async function callWeeklyPlannerModel(prompt, colourRules = []) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        throw new Error("GEMINI_API_KEY is not configured.");
    }

    const rulesText = formatColourRulesForPrompt(colourRules);

    const config = {
        systemInstruction: `You are an expert weekly schedule planner for Schedulite.
Your job is to build a realistic, balanced weekly schedule around the user's fixed Google Calendar events (lectures, labs, meetings, appointments).

STRICT SCHEDULING RULES:
1. NEVER overlap with any Fixed Busy Calendar Event. Leave at least 15-30 minutes of travel/transition buffer before and after lectures or campus events when changing locations.
2. NEVER schedule any block in the past (before Current Local Date & Time).
3. Follow the user's Standing Scheduling Rules & Preferences strictly:
   - General school/university work, coursework, labs, and revision MUST be located at "Bill Bryson Library".
   - Software Engineering school work (e.g. COMP2281, software engineering project/coding/docs) MUST be located at "Home" (NOT at the library).
   - Gym sessions MUST be 1 hour ("1"), off-peak: prefer arrival time (start_time) around 21:00 to 22:00 (or early morning 06:30-08:00 if late evening is busy). Space gym days sensibly across the week.
   - Include practical weekly essentials like grocery shopping (~1 hr, off-peak) and reasonable meal prep / life admin if they fit cleanly without overcrowding.
4. Incorporate the user's Uncompleted To-Do Tasks (prioritizing [PINNED] tasks) and any Extra Things User Wants Scheduled This Week.
5. Keep the schedule realistic and sustainable: do not pack every single free hour wall-to-wall; leave breathing room for meals, rest, and sleep.
6. For colour, choose strictly based on the user's configured category colour rules below (unless the user's Standing Scheduling Rules explicitly specify a different colour for a particular activity):
${rulesText}`.trim(),
        responseMimeType: "application/json",
        responseJsonSchema: WeeklyPlanSchema
    };

    try {
        const response = await ai.models.generateContent({
            model: "gemini-3.8-flash",
            contents: prompt,
            config
        });
        if (!response || !response.text) return null;
        return JSON.parse(response.text);
    } catch (err) {
        console.warn("gemini-3.8-flash planner call failed, trying gemini-3.5-flash-lite fallback:", err.message);
        const response = await ai.models.generateContent({
            model: "gemini-3.5-flash-lite",
            contents: prompt,
            config
        });
        if (!response || !response.text) return null;
        return JSON.parse(response.text);
    }
}

async function clearPlannedTasksInWindow(startDate, endDate) {
    const existingPlanned = await new Promise((resolve, reject) => {
        db.all(
            `SELECT id, google_event_id FROM tasks WHERE is_planner_task = 1 AND deadline >= ? AND deadline <= ?`,
            [startDate, endDate],
            (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            }
        );
    });

    for (const row of existingPlanned) {
        if (row.google_event_id) {
            await deleteGoogleCalendarEvent(row.google_event_id);
        }
    }

    if (existingPlanned.length > 0) {
        await new Promise((resolve, reject) => {
            db.run(
                `DELETE FROM tasks WHERE is_planner_task = 1 AND deadline >= ? AND deadline <= ?`,
                [startDate, endDate],
                (err) => {
                    if (err) reject(err);
                    else resolve();
                }
            );
        });
    }

    return existingPlanned.length;
}

async function clearPlannedWeek(weekMode = "coming", nowDate = new Date()) {
    const weekWindow = getWeekWindow(weekMode, nowDate);
    const removedCount = await clearPlannedTasksInWindow(weekWindow.startDate, weekWindow.endDate);
    return {
        success: true,
        weekMode: weekWindow.weekMode,
        weekRange: {
            startDate: weekWindow.startDate,
            endDate: weekWindow.endDate,
            weekKey: weekWindow.weekKey
        },
        removedCount
    };
}

async function generateWeeklyPlan(options = {}) {
    if (isPlanningInProgress) {
        return {
            success: false,
            reason: "Weekly planning is already in progress. Please wait a moment."
        };
    }

    isPlanningInProgress = true;

    try {
        const nowDate = options.nowDate instanceof Date ? options.nowDate : new Date();
        const weekWindow = getWeekWindow(options.weekMode || "coming", nowDate);
        const customInstructions = typeof options.customInstructions === "string" ? options.customInstructions.trim() : "";

        let preferencesText;
        if (typeof options.preferences === "string" && options.preferences.trim()) {
            preferencesText = await savePlannerPreferences(options.preferences);
        } else {
            preferencesText = await getSavedPlannerPreferences();
        }

        // 1. Fetch Google Calendar events across all selected calendars for the target week
        const calendarResult = await listGoogleCalendarEvents(weekWindow.timeMinIso, weekWindow.timeMaxIso);

        if (calendarResult.needsCalendarReauth) {
            return {
                success: false,
                needsReauth: true,
                reason: "Google Calendar permission needs updating so Schedulite can read your subscribed/secondary calendars (such as your university timetable). Click 'Enable All Calendars' in the top bar, then click Reschedule Week again."
            };
        }

        // 2. Load local tasks and uncompleted day tasks
        const localTasks = await new Promise((resolve, reject) => {
            db.all(`SELECT * FROM tasks ORDER BY deadline ASC, start_time ASC`, [], (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            });
        });

        const dayTasks = await new Promise((resolve, reject) => {
            db.all(
                `SELECT * FROM day_tasks WHERE completed = 0 ORDER BY pinned DESC, id DESC`,
                [],
                (err, rows) => {
                    if (err) reject(err);
                    else resolve(rows || []);
                }
            );
        });

        // 3. Build fixed busy intervals and upcoming deadlines (up to 14 days beyond week end)
        const fixedBusyIntervals = buildFixedBusyIntervals(calendarResult.events, localTasks, weekWindow);
        const horizonEndStr = formatLocalDate(addDays(new Date(`${weekWindow.endDate}T00:00:00`), 14));
        const upcomingDeadlines = localTasks.filter((t) => {
            return !t.is_planner_task && t.deadline && t.deadline >= weekWindow.effectiveStartDate && t.deadline <= horizonEndStr;
        });

        // 4. Build prompt and call Gemini (or injected test model)
        const prompt = buildWeeklyPlannerPrompt({
            weekWindow,
            nowDate,
            fixedBusyIntervals,
            upcomingDeadlines,
            dayTasks,
            preferencesText,
            customInstructions
        });

        const colourRules = await loadConfiguredColourRules();

        const modelFn = typeof options.modelCallOverride === "function"
            ? options.modelCallOverride
            : callWeeklyPlannerModel;

        const planResult = await modelFn(prompt, colourRules);
        if (!planResult || !Array.isArray(planResult.blocks)) {
            return {
                success: false,
                reason: "The planner model did not return a valid schedule."
            };
        }

        // 5. Validate blocks and filter out any accidental overlaps
        const { blocks: validBlocks, skippedConflicts } = validateAndFilterPlannedBlocks(
            planResult.blocks,
            weekWindow,
            fixedBusyIntervals,
            nowDate,
            colourRules
        );

        // 6. Replace previous planner blocks for this target week
        const replacedCount = await clearPlannedTasksInWindow(weekWindow.startDate, weekWindow.endDate);

        // 7. Insert new planned blocks and sync to Google Calendar
        const createdTasks = [];
        for (const block of validBlocks) {
            const insertedId = await new Promise((resolve, reject) => {
                db.run(
                    `INSERT INTO tasks (title, description, priority, deadline, start_time, duration, colour, is_planner_task, planner_week_key)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
                    [
                        block.title,
                        block.description,
                        block.priority,
                        block.deadline,
                        block.start_time,
                        block.duration,
                        block.colour,
                        weekWindow.weekKey
                    ],
                    function (err) {
                        if (err) reject(err);
                        else resolve(this.lastID);
                    }
                );
            });

            const createdTask = {
                id: insertedId,
                title: block.title,
                description: block.description,
                location: block.location,
                priority: block.priority,
                deadline: block.deadline,
                start_time: block.start_time,
                duration: block.duration,
                colour: block.colour,
                is_planner_task: 1,
                planner_week_key: weekWindow.weekKey
            };

            createdTasks.push(createdTask);

            if (calendarResult.connected) {
                await syncTaskWithGoogleCalendar(insertedId);
            }
        }

        return {
            success: true,
            weekMode: weekWindow.weekMode,
            weekRange: {
                startDate: weekWindow.startDate,
                endDate: weekWindow.endDate,
                effectiveStartDate: weekWindow.effectiveStartDate,
                weekKey: weekWindow.weekKey
            },
            calendarConnected: Boolean(calendarResult.connected),
            calendarExpired: Boolean(calendarResult.expired),
            calendarsChecked: Number(calendarResult.calendarsChecked) || 0,
            fixedEventsCount: fixedBusyIntervals.length,
            replacedCount,
            createdCount: createdTasks.length,
            skippedConflicts,
            summary: String(planResult.summary || "").trim(),
            tasks: createdTasks
        };
    } catch (error) {
        console.error("Error generating weekly plan:", error.message);
        return {
            success: false,
            reason: error.message || "Failed to generate weekly plan."
        };
    } finally {
        isPlanningInProgress = false;
    }
}

async function checkAndRunAutoPlan(options = {}) {
    if (isPlanningInProgress) {
        return { triggered: false, reason: "already_planning" };
    }

    const nowDate = options.nowDate instanceof Date ? options.nowDate : new Date();
    const settings = await getAutoPlanSettings();
    const decision = shouldTriggerAutoPlan(settings, nowDate);

    if (!decision.shouldRun) {
        return { triggered: false, reason: decision.reason };
    }

    const { isGoogleConnected, isGoogleTokenExpired } = getGoogleAuthState();
    const allowOffline = Boolean(options.allowOffline);

    if (!allowOffline && (!isGoogleConnected || isGoogleTokenExpired)) {
        return { triggered: false, reason: "google_not_connected" };
    }

    console.log(`[Auto-Planner] Running scheduled weekly plan for coming week (${decision.weekKey})...`);
    const result = await generateWeeklyPlan({
        weekMode: "coming",
        nowDate,
        modelCallOverride: options.modelCallOverride
    });

    if (result && result.success) {
        await recordAutoPlanRun(decision.weekKey, nowDate.toISOString());
        console.log(`[Auto-Planner] Scheduled ${result.createdCount} blocks for ${decision.weekKey}.`);
        return { triggered: true, result };
    }

    console.warn("[Auto-Planner] Scheduled weekly plan failed:", result?.reason || "unknown error");
    return { triggered: false, reason: result?.reason || "generation_failed" };
}

function startAutoPlannerTimer() {
    if (autoPlannerTimer) {
        clearInterval(autoPlannerTimer);
        autoPlannerTimer = null;
    }

    if (isTestEnv) return;

    console.log("[Auto-Planner] Weekly auto-planner watcher started (checks every 60s).");
    autoPlannerTimer = setInterval(async () => {
        try {
            await checkAndRunAutoPlan();
        } catch (err) {
            console.error("[Auto-Planner] Timer check error:", err.message);
        }
    }, 60 * 1000);
}

module.exports = {
    WeeklyPlanSchema,
    ALLOWED_PLANNER_COLOURS,
    DEFAULT_AUTO_PLAN_CONFIG,
    getIsPlanningInProgress,
    formatLocalDate,
    getWeekWindow,
    getSavedPlannerPreferences,
    savePlannerPreferences,
    normalizeAutoPlanConfig,
    getAutoPlanSettings,
    saveAutoPlanSettings,
    computeNextAutoPlanRun,
    shouldTriggerAutoPlan,
    checkAndRunAutoPlan,
    startAutoPlannerTimer,
    buildFixedBusyIntervals,
    hasTimeOverlap,
    validateAndFilterPlannedBlocks,
    buildWeeklyPlannerPrompt,
    loadConfiguredColourRules,
    formatColourRulesForPrompt,
    clearPlannedWeek,
    generateWeeklyPlan
};
