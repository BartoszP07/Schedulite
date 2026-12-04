const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { GoogleGenAI } = require("@google/genai");
const { db, normaliseDayTaskColour, formatDayTask, getEmailCategoriesCache } = require("./db");
const {
    listGoogleCalendarEvents,
    syncTaskWithGoogleCalendar,
    deleteGoogleCalendarEvent
} = require("./googleCalendar");
const { syncRecentEmails } = require("./emailSync");
const { generateWeeklyPlan } = require("./weekPlanner");

const defaultAi = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY || "test-gemini-key"
});

const PRIMARY_VOICE_MODEL = process.env.VOICE_ASSISTANT_MODEL || "gemini-4-hydrogen";
const FALLBACK_VOICE_MODEL = "gemini-3.5-flash-lite";
const MAX_TOOL_ROUNDS = 6;
let cachedPiperRoute = null;

function dbAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
        });
    });
}

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row || null);
        });
    });
}

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

async function loadVoiceColourRules() {
    try {
        const rows = await dbAll(`SELECT category_key, label, description, colour FROM email_categories ORDER BY rowid ASC`);
        if (Array.isArray(rows) && rows.length > 0) {
            return rows;
        }
    } catch {}
    return getEmailCategoriesCache();
}

function formatVoiceColourRules(colourRules = []) {
    const list = Array.isArray(colourRules) && colourRules.length > 0
        ? colourRules
        : getEmailCategoriesCache();
    return list
        .map((c) => `- "${String(c.colour || "").toLowerCase()}": ${c.label} (${c.description})`)
        .join("\n");
}

function buildVoiceSystemInstruction(timezone, colourRules = []) {
    const now = new Date();
    const tz = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London";
    let localNowStr;
    let isoDate;
    try {
        localNowStr = new Intl.DateTimeFormat("en-GB", {
            timeZone: tz,
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
        }).format(now);
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: tz,
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(now);
        const y = parts.find((p) => p.type === "year")?.value;
        const m = parts.find((p) => p.type === "month")?.value;
        const d = parts.find((p) => p.type === "day")?.value;
        isoDate = `${y}-${m}-${d}`;
    } catch {
        localNowStr = now.toISOString();
        isoDate = now.toISOString().slice(0, 10);
    }

    const colourRulesText = formatVoiceColourRules(colourRules);

    return [
        "You are Schedulite's personal voice assistant helping the user manage their schedule, tasks, and calendar.",
        `Current local date & time: ${localNowStr} (today is ${isoDate}, timezone: ${tz}).`,
        "",
        "User's configured Category Colour Rules (ALWAYS pass the matching hex colour in `colour` when calling `create_scheduled_task` unless the user explicitly asks for a different colour):",
        colourRulesText,
        "",
        "Style rules (CRITICAL because your reply will be read aloud over voice):",
        "- Keep replies short, natural, and conversational — usually 1 to 3 concise sentences.",
        "- Do NOT use markdown formatting (no asterisks, bullet lists, headings, code blocks, or backticks).",
        "- Do NOT read out raw database IDs, hex colour codes, or ISO timestamps; speak natural dates and times like 'tomorrow at 3 PM' or 'Friday at 9:30 AM'.",
        "",
        "Tool usage rules:",
        "- Use tools to inspect or modify Schedulite whenever the user asks about their schedule, quick tasks, Google Calendar, emails, or weekly plan.",
        "- Distinguish between Scheduled Tasks (calendar/deadline items with dates and times) and Quick Tasks (general to-do checklist items without a fixed time).",
        "- When creating a scheduled task, always choose the `colour` hex code that matches the Category Colour Rules above (e.g., meetings -> the Meetings rule colour, deadlines/coursework -> the Deadlines rule colour).",
        "- Before updating, completing, or deleting an existing item, call the corresponding get tool first if you don't already know its exact ID.",
        "- For destructive actions (deleting a scheduled task, deleting a quick task, or clearing completed quick tasks), ask for brief verbal confirmation first unless the user explicitly confirmed in this turn.",
        "- If a tool returns an error or Google Calendar isn't connected, explain it briefly and naturally."
    ].join("\n");
}

const VOICE_TOOLS = [
    {
        type: "function",
        name: "get_scheduled_tasks",
        description: "List scheduled tasks from Schedulite. Optionally filter by date, date range, priority, or keyword.",
        parameters: {
            type: "object",
            properties: {
                date: { type: "string", description: "Exact date filter in YYYY-MM-DD format." },
                from_date: { type: "string", description: "Start of date range (inclusive) in YYYY-MM-DD format." },
                to_date: { type: "string", description: "End of date range (inclusive) in YYYY-MM-DD format." },
                priority: { type: "string", enum: ["High", "Medium", "Low"], description: "Filter by priority." },
                search: { type: "string", description: "Case-insensitive substring match against title or description." }
            }
        }
    },
    {
        type: "function",
        name: "create_scheduled_task",
        description: "Create a new scheduled task (and automatically sync it to Google Calendar).",
        parameters: {
            type: "object",
            properties: {
                title: { type: "string", description: "Concise task title." },
                description: { type: "string", description: "Optional notes or location." },
                priority: { type: "string", enum: ["High", "Medium", "Low"], description: "Priority level (default Medium)." },
                deadline: { type: "string", description: "Date in YYYY-MM-DD format." },
                start_time: { type: "string", description: "Optional 24-hour start time in HH:MM format." },
                duration: { type: "string", description: "Optional duration in hours as a numeric string (e.g. '1', '1.5', '2')." },
                colour: { type: "string", description: "Hex colour from the user's configured Category Colour Rules in the system prompt (unless the user explicitly asks for a different colour)." }
            },
            required: ["title", "deadline"]
        }
    },
    {
        type: "function",
        name: "update_scheduled_task",
        description: "Update an existing scheduled task by ID. Only provided fields are changed; others are kept.",
        parameters: {
            type: "object",
            properties: {
                id: { type: "integer", description: "Task ID." },
                title: { type: "string", description: "New title." },
                description: { type: "string", description: "New description." },
                priority: { type: "string", enum: ["High", "Medium", "Low"], description: "New priority." },
                deadline: { type: "string", description: "New date in YYYY-MM-DD format." },
                start_time: { type: "string", description: "New 24-hour start time in HH:MM format." },
                duration: { type: "string", description: "New duration in hours (e.g. '1', '1.5')." },
                colour: { type: "string", description: "New hex colour." }
            },
            required: ["id"]
        }
    },
    {
        type: "function",
        name: "complete_scheduled_task",
        description: "Mark a scheduled task as complete (removes it from Schedulite while keeping its Google Calendar event).",
        parameters: {
            type: "object",
            properties: {
                id: { type: "integer", description: "Task ID to complete." }
            },
            required: ["id"]
        }
    },
    {
        type: "function",
        name: "delete_scheduled_task",
        description: "Permanently delete a scheduled task and its linked Google Calendar event. Confirm with user first.",
        parameters: {
            type: "object",
            properties: {
                id: { type: "integer", description: "Task ID to delete." }
            },
            required: ["id"]
        }
    },
    {
        type: "function",
        name: "get_quick_tasks",
        description: "List Quick Tasks (the general checklist notepad).",
        parameters: {
            type: "object",
            properties: {
                include_completed: { type: "boolean", description: "Whether to include completed quick tasks (default true)." }
            }
        }
    },
    {
        type: "function",
        name: "add_quick_task",
        description: "Add a new item to the Quick Tasks checklist.",
        parameters: {
            type: "object",
            properties: {
                title: { type: "string", description: "Task name." },
                description: { type: "string", description: "Optional note." },
                colour: { type: "string", description: "Optional hex colour." }
            },
            required: ["title"]
        }
    },
    {
        type: "function",
        name: "toggle_quick_task",
        description: "Toggle a Quick Task between done and not done.",
        parameters: {
            type: "object",
            properties: {
                id: { type: "integer", description: "Quick task ID." }
            },
            required: ["id"]
        }
    },
    {
        type: "function",
        name: "pin_quick_task",
        description: "Pin or unpin a Quick Task to the top of the list.",
        parameters: {
            type: "object",
            properties: {
                id: { type: "integer", description: "Quick task ID." }
            },
            required: ["id"]
        }
    },
    {
        type: "function",
        name: "delete_quick_task",
        description: "Permanently delete a Quick Task by ID. Confirm with user first.",
        parameters: {
            type: "object",
            properties: {
                id: { type: "integer", description: "Quick task ID." }
            },
            required: ["id"]
        }
    },
    {
        type: "function",
        name: "clear_completed_quick_tasks",
        description: "Delete all ticked/completed Quick Tasks. Confirm with user first.",
        parameters: {
            type: "object",
            properties: {}
        }
    },
    {
        type: "function",
        name: "get_calendar_events",
        description: "Fetch events from the user's connected Google Calendar for a date range.",
        parameters: {
            type: "object",
            properties: {
                from_date: { type: "string", description: "Start date in YYYY-MM-DD format." },
                to_date: { type: "string", description: "End date in YYYY-MM-DD format." }
            },
            required: ["from_date", "to_date"]
        }
    },
    {
        type: "function",
        name: "run_week_planner",
        description: "Run Schedulite's AI Week Planner to schedule study, gym, and errands around fixed calendar events.",
        parameters: {
            type: "object",
            properties: {
                week_mode: {
                    type: "string",
                    enum: ["coming", "current", "next7"],
                    description: "Which week window to plan (default 'coming')."
                },
                custom_instructions: {
                    type: "string",
                    description: "Optional extra things the user wants scheduled this week."
                }
            }
        }
    },
    {
        type: "function",
        name: "sync_emails",
        description: "Scan recent Gmail messages to automatically extract new deadlines or events into Schedulite.",
        parameters: {
            type: "object",
            properties: {}
        }
    }
];

async function executeVoiceTool(name, args = {}, state = { mutated: { tasks: false, dayTasks: false }, actions: [] }) {
    const safeArgs = args && typeof args === "object" ? args : {};

    switch (name) {
        case "get_scheduled_tasks": {
            const rows = await dbAll(`SELECT id, title, description, priority, deadline, start_time, duration, colour, is_planner_task FROM tasks ORDER BY deadline ASC, start_time ASC`);
            let filtered = rows;
            if (safeArgs.date) {
                filtered = filtered.filter((r) => String(r.deadline || "").slice(0, 10) === safeArgs.date);
            }
            if (safeArgs.from_date) {
                filtered = filtered.filter((r) => String(r.deadline || "").slice(0, 10) >= safeArgs.from_date);
            }
            if (safeArgs.to_date) {
                filtered = filtered.filter((r) => String(r.deadline || "").slice(0, 10) <= safeArgs.to_date);
            }
            if (safeArgs.priority) {
                filtered = filtered.filter((r) => String(r.priority || "").toLowerCase() === String(safeArgs.priority).toLowerCase());
            }
            if (safeArgs.search) {
                const q = String(safeArgs.search).toLowerCase();
                filtered = filtered.filter((r) =>
                    String(r.title || "").toLowerCase().includes(q) ||
                    String(r.description || "").toLowerCase().includes(q)
                );
            }
            return { count: filtered.length, tasks: filtered };
        }

        case "create_scheduled_task": {
            const title = String(safeArgs.title || "").trim();
            const deadline = String(safeArgs.deadline || "").trim();
            if (!title || !deadline) {
                return { error: "Both title and deadline (YYYY-MM-DD) are required." };
            }
            const description = String(safeArgs.description || "").trim();
            const priority = ["High", "Medium", "Low"].includes(safeArgs.priority) ? safeArgs.priority : "Medium";
            const startTime = String(safeArgs.start_time || "").trim();
            const duration = String(safeArgs.duration || "").trim();
            const colour = /^#[0-9A-Fa-f]{6}$/.test(String(safeArgs.colour || "").trim())
                ? String(safeArgs.colour).trim().toLowerCase()
                : "#4285f4";

            const result = await dbRun(
                `INSERT INTO tasks (title, description, priority, deadline, start_time, duration, colour) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [title, description, priority, deadline, startTime, duration, colour]
            );
            syncTaskWithGoogleCalendar(result.lastID);
            state.mutated.tasks = true;
            state.actions.push(`Scheduled "${title}"`);
            return { success: true, id: result.lastID, title, deadline, start_time: startTime, duration, priority };
        }

        case "update_scheduled_task": {
            const taskId = Number(safeArgs.id);
            if (!Number.isInteger(taskId) || taskId <= 0) {
                return { error: "Valid task id is required." };
            }
            const existing = await dbGet(`SELECT * FROM tasks WHERE id = ?`, [taskId]);
            if (!existing) {
                return { error: `Task ${taskId} not found.` };
            }
            const updated = {
                title: safeArgs.title !== undefined ? String(safeArgs.title).trim() : existing.title,
                description: safeArgs.description !== undefined ? String(safeArgs.description).trim() : existing.description,
                priority: ["High", "Medium", "Low"].includes(safeArgs.priority) ? safeArgs.priority : existing.priority,
                deadline: safeArgs.deadline !== undefined ? String(safeArgs.deadline).trim() : existing.deadline,
                start_time: safeArgs.start_time !== undefined ? String(safeArgs.start_time).trim() : existing.start_time,
                duration: safeArgs.duration !== undefined ? String(safeArgs.duration).trim() : existing.duration,
                colour: safeArgs.colour !== undefined && /^#[0-9A-Fa-f]{6}$/.test(String(safeArgs.colour).trim())
                    ? String(safeArgs.colour).trim().toLowerCase()
                    : existing.colour
            };

            await dbRun(
                `UPDATE tasks
                 SET title = ?, description = ?, priority = ?, deadline = ?, start_time = ?, duration = ?, colour = ?,
                     overdue_notified_at = '', overdue_snoozed_until = ''
                 WHERE id = ?`,
                [updated.title, updated.description, updated.priority, updated.deadline, updated.start_time, updated.duration, updated.colour, taskId]
            );
            syncTaskWithGoogleCalendar(taskId);
            state.mutated.tasks = true;
            state.actions.push(`Updated "${updated.title}"`);
            return { success: true, id: taskId, ...updated };
        }

        case "complete_scheduled_task": {
            const taskId = Number(safeArgs.id);
            const existing = await dbGet(`SELECT id, title FROM tasks WHERE id = ?`, [taskId]);
            if (!existing) return { error: `Task ${taskId} not found.` };
            await dbRun(`DELETE FROM tasks WHERE id = ?`, [taskId]);
            state.mutated.tasks = true;
            state.actions.push(`Completed "${existing.title}"`);
            return { success: true, completedTitle: existing.title };
        }

        case "delete_scheduled_task": {
            const taskId = Number(safeArgs.id);
            const existing = await dbGet(`SELECT id, title, google_event_id FROM tasks WHERE id = ?`, [taskId]);
            if (!existing) return { error: `Task ${taskId} not found.` };
            await dbRun(`DELETE FROM tasks WHERE id = ?`, [taskId]);
            if (existing.google_event_id) {
                deleteGoogleCalendarEvent(existing.google_event_id);
            }
            state.mutated.tasks = true;
            state.actions.push(`Deleted "${existing.title}"`);
            return { success: true, deletedTitle: existing.title };
        }

        case "get_quick_tasks": {
            const includeCompleted = safeArgs.include_completed !== false;
            const rows = await dbAll(`SELECT * FROM day_tasks ORDER BY pinned DESC, completed ASC, id DESC`);
            const formatted = rows.map(formatDayTask).filter((t) => includeCompleted || !t.completed);
            return { count: formatted.length, tasks: formatted };
        }

        case "add_quick_task": {
            const title = String(safeArgs.title || "").trim();
            if (!title) return { error: "Task title is required." };
            const description = String(safeArgs.description || "").trim();
            const colour = normaliseDayTaskColour(safeArgs.colour);
            const result = await dbRun(
                `INSERT INTO day_tasks (title, description, completed, colour) VALUES (?, ?, 0, ?)`,
                [title, description, colour]
            );
            const row = await dbGet(`SELECT * FROM day_tasks WHERE id = ?`, [result.lastID]);
            state.mutated.dayTasks = true;
            state.actions.push(`Added quick task "${title}"`);
            return { success: true, task: formatDayTask(row) };
        }

        case "toggle_quick_task": {
            const taskId = Number(safeArgs.id);
            const existing = await dbGet(`SELECT * FROM day_tasks WHERE id = ?`, [taskId]);
            if (!existing) return { error: `Quick task ${taskId} not found.` };
            const nextState = existing.completed ? 0 : 1;
            await dbRun(`UPDATE day_tasks SET completed = ? WHERE id = ?`, [nextState, taskId]);
            const updated = await dbGet(`SELECT * FROM day_tasks WHERE id = ?`, [taskId]);
            state.mutated.dayTasks = true;
            state.actions.push(`${nextState ? "Ticked" : "Unticked"} "${existing.title}"`);
            return { success: true, task: formatDayTask(updated) };
        }

        case "pin_quick_task": {
            const taskId = Number(safeArgs.id);
            const existing = await dbGet(`SELECT * FROM day_tasks WHERE id = ?`, [taskId]);
            if (!existing) return { error: `Quick task ${taskId} not found.` };
            const nextPin = existing.pinned ? 0 : 1;
            await dbRun(`UPDATE day_tasks SET pinned = ? WHERE id = ?`, [nextPin, taskId]);
            const updated = await dbGet(`SELECT * FROM day_tasks WHERE id = ?`, [taskId]);
            state.mutated.dayTasks = true;
            state.actions.push(`${nextPin ? "Pinned" : "Unpinned"} "${existing.title}"`);
            return { success: true, task: formatDayTask(updated) };
        }

        case "delete_quick_task": {
            const taskId = Number(safeArgs.id);
            const existing = await dbGet(`SELECT id, title FROM day_tasks WHERE id = ?`, [taskId]);
            if (!existing) return { error: `Quick task ${taskId} not found.` };
            await dbRun(`DELETE FROM day_tasks WHERE id = ?`, [taskId]);
            state.mutated.dayTasks = true;
            state.actions.push(`Deleted quick task "${existing.title}"`);
            return { success: true, deletedTitle: existing.title };
        }

        case "clear_completed_quick_tasks": {
            const result = await dbRun(`DELETE FROM day_tasks WHERE completed = 1`);
            state.mutated.dayTasks = true;
            state.actions.push(`Cleared ${result.changes} completed quick task(s)`);
            return { success: true, deletedCount: result.changes };
        }

        case "get_calendar_events": {
            const fromDate = String(safeArgs.from_date || "").trim();
            const toDate = String(safeArgs.to_date || "").trim();
            if (!fromDate || !toDate) {
                return { error: "from_date and to_date (YYYY-MM-DD) are required." };
            }
            const timeMin = `${fromDate}T00:00:00Z`;
            const timeMax = `${toDate}T23:59:59Z`;
            const calResult = await listGoogleCalendarEvents(timeMin, timeMax);
            if (!calResult || calResult.connected === false) {
                return {
                    connected: false,
                    expired: Boolean(calResult && calResult.expired),
                    error: (calResult && calResult.error) || "Google Calendar is not connected."
                };
            }
            const rawEvents = Array.isArray(calResult)
                ? calResult
                : (Array.isArray(calResult.events) ? calResult.events : []);
            const simplified = rawEvents.map((ev) => ({
                summary: ev.summary || "(Untitled)",
                start: typeof ev.start === "string" ? ev.start : (ev.start?.dateTime || ev.start?.date || ""),
                end: typeof ev.end === "string" ? ev.end : (ev.end?.dateTime || ev.end?.date || ""),
                location: ev.location || "",
                calendar: ev.calendarName || "",
                isAllDay: Boolean(ev.isAllDay)
            }));
            return {
                connected: true,
                calendarsChecked: calResult.calendarsChecked || 1,
                count: simplified.length,
                events: simplified
            };
        }

        case "run_week_planner": {
            const weekMode = ["coming", "current", "next7"].includes(safeArgs.week_mode)
                ? safeArgs.week_mode
                : "coming";
            const customInstructions = String(safeArgs.custom_instructions || "").trim();
            const result = await generateWeeklyPlan({ weekMode, customInstructions });
            if (result && result.success) {
                state.mutated.tasks = true;
                state.actions.push(`Planned ${weekMode} week`);
            }
            return result;
        }

        case "sync_emails": {
            const result = await syncRecentEmails();
            if (result && result.addedTasks > 0) {
                state.mutated.tasks = true;
            }
            state.actions.push("Synced recent emails");
            return result;
        }

        default:
            return { error: `Unknown tool: ${name}` };
    }
}

function extractInteractionText(interaction) {
    if (!interaction) return "";
    if (typeof interaction.output_text === "string" && interaction.output_text.trim()) {
        return interaction.output_text.trim();
    }
    const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
    const textParts = [];
    for (const step of steps) {
        if (step && step.type === "model_output" && Array.isArray(step.content)) {
            for (const part of step.content) {
                if (part && part.type === "text" && typeof part.text === "string") {
                    textParts.push(part.text);
                }
            }
        }
    }
    return textParts.join("").trim();
}

async function createInteractionWithFallback(aiClient, payload) {
    try {
        return await aiClient.interactions.create({
            ...payload,
            model: PRIMARY_VOICE_MODEL
        });
    } catch (err) {
        if (PRIMARY_VOICE_MODEL === FALLBACK_VOICE_MODEL) throw err;
        console.warn(`Voice assistant primary model (${PRIMARY_VOICE_MODEL}) failed, falling back to ${FALLBACK_VOICE_MODEL}:`, err.message);
        return await aiClient.interactions.create({
            ...payload,
            model: FALLBACK_VOICE_MODEL
        });
    }
}

async function handleVoiceTurn({ message, interactionId = null, timezone = null, aiClient = defaultAi }) {
    const cleanedMessage = String(message || "").trim();
    if (!cleanedMessage) {
        throw new Error("Message is required.");
    }

    const colourRules = await loadVoiceColourRules();
    const systemInstruction = buildVoiceSystemInstruction(timezone, colourRules);
    const state = {
        mutated: { tasks: false, dayTasks: false },
        actions: []
    };

    const requestPayload = {
        input: cleanedMessage,
        system_instruction: systemInstruction,
        tools: VOICE_TOOLS
    };
    if (interactionId) {
        requestPayload.previous_interaction_id = interactionId;
    }

    let interaction = await createInteractionWithFallback(aiClient, requestPayload);
    let rounds = 0;

    while (rounds < MAX_TOOL_ROUNDS) {
        const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
        const functionCalls = steps.filter((s) => s && s.type === "function_call");
        if (functionCalls.length === 0) break;

        rounds += 1;
        const toolResultsInput = [];
        for (const call of functionCalls) {
            let toolResult;
            try {
                toolResult = await executeVoiceTool(call.name, call.arguments, state);
            } catch (err) {
                toolResult = { error: err.message || "Tool execution failed." };
            }
            toolResultsInput.push({
                type: "function_result",
                name: call.name,
                call_id: call.id,
                result: JSON.stringify(toolResult)
            });
        }

        interaction = await createInteractionWithFallback(aiClient, {
            previous_interaction_id: interaction.id,
            input: toolResultsInput,
            system_instruction: systemInstruction,
            tools: VOICE_TOOLS
        });
    }

    const reply = extractInteractionText(interaction) || "Done.";
    return {
        reply,
        interactionId: interaction.id || null,
        actions: state.actions,
        mutated: state.mutated
    };
}

function getVoiceStatus() {
    const ttsUrl = (process.env.TTS_SERVER_URL || "").trim();
    const ttsProvider = (process.env.TTS_PROVIDER || (ttsUrl ? "piper" : "browser")).trim().toLowerCase();
    const isEdge = ttsProvider === "edge";
    const ttsConfigured = isEdge || Boolean(ttsUrl);
    return {
        assistantConfigured: Boolean(process.env.GEMINI_API_KEY),
        model: PRIMARY_VOICE_MODEL,
        ttsConfigured,
        ttsProvider: ttsConfigured ? ttsProvider : "browser"
    };
}

function runEdgeTts(cleanText) {
    return new Promise((resolve, reject) => {
        const edgeBin = (process.env.EDGE_TTS_BIN || "edge-tts").trim();
        const voice = (process.env.TTS_VOICE || "en-GB-SoniaNeural").trim();
        const tmpFile = path.join(os.tmpdir(), `schedulite-tts-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);

        execFile(
            edgeBin,
            ["--voice", voice, "--text", cleanText, "--write-media", tmpFile],
            { timeout: 12000 },
            async (err) => {
                if (err) {
                    fs.promises.unlink(tmpFile).catch(() => {});
                    reject(new Error(`edge-tts failed: ${err.message}`));
                    return;
                }
                try {
                    const buffer = await fs.promises.readFile(tmpFile);
                    fs.promises.unlink(tmpFile).catch(() => {});
                    resolve({
                        available: true,
                        contentType: "audio/mpeg",
                        buffer
                    });
                } catch (readErr) {
                    fs.promises.unlink(tmpFile).catch(() => {});
                    reject(readErr);
                }
            }
        );
    });
}

async function synthesizeSpeech(text) {
    const provider = (process.env.TTS_PROVIDER || "piper").trim().toLowerCase();
    const cleanText = String(text || "").trim();
    if (!cleanText) {
        return { available: false, reason: "Empty text" };
    }

    if (provider === "edge") {
        return await runEdgeTts(cleanText);
    }

    const ttsUrl = (process.env.TTS_SERVER_URL || "").trim().replace(/\/+$/, "");
    if (!ttsUrl) {
        return { available: false, reason: "TTS_SERVER_URL not configured" };
    }

    if (provider === "openai" || provider === "kokoro") {
        const endpoint = ttsUrl.endsWith("/v1/audio/speech") ? ttsUrl : `${ttsUrl}/v1/audio/speech`;
        const response = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: process.env.TTS_MODEL || "kokoro",
                voice: process.env.TTS_VOICE || "af_heart",
                input: cleanText,
                response_format: "mp3"
            }),
            signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) {
            throw new Error(`TTS server responded with HTTP ${response.status}`);
        }
        const arrayBuf = await response.arrayBuffer();
        return {
            available: true,
            contentType: response.headers.get("content-type") || "audio/mpeg",
            buffer: Buffer.from(arrayBuf)
        };
    }

    // Default: Piper HTTP server (`python3 -m piper.http_server`)
    // Different Piper versions expose POST /synthesize, POST /api/tts, POST /, or GET /?text=...
    const piperCandidates = [
        { key: "post-synthesize", method: "POST", path: "/synthesize" },
        { key: "post-api-tts", method: "POST", path: "/api/tts" },
        { key: "post-root", method: "POST", path: "/" },
        { key: "get-root", method: "GET", path: "/" }
    ];
    if (cachedPiperRoute) {
        const idx = piperCandidates.findIndex((c) => c.key === cachedPiperRoute);
        if (idx > 0) {
            const [hit] = piperCandidates.splice(idx, 1);
            piperCandidates.unshift(hit);
        }
    }

    let lastError = "Piper TTS server did not return valid audio";
    for (const candidate of piperCandidates) {
        const url = candidate.method === "GET"
            ? `${ttsUrl}${candidate.path}?text=${encodeURIComponent(cleanText)}`
            : `${ttsUrl}${candidate.path}`;
        const fetchOpts = candidate.method === "GET"
            ? { method: "GET", signal: AbortSignal.timeout(15000) }
            : {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text: cleanText }),
                signal: AbortSignal.timeout(15000)
            };

        const response = await fetch(url, fetchOpts);
        if (!response.ok) {
            lastError = `${candidate.method} ${candidate.path} -> HTTP ${response.status}`;
            if (response.status === 404 || response.status === 405) {
                continue;
            }
            throw new Error(`Piper TTS server responded with HTTP ${response.status}`);
        }

        const arrayBuf = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);
        const rawContentType = (response.headers.get("content-type") || "").toLowerCase();
        const isRiffWav = buffer.length >= 44 && buffer.subarray(0, 4).toString("ascii") === "RIFF";
        const isMp3 = buffer.length >= 3 && (
            buffer.subarray(0, 3).toString("ascii") === "ID3" ||
            (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
        );
        const isOgg = buffer.length >= 4 && buffer.subarray(0, 4).toString("ascii") === "OggS";

        if (!isRiffWav && !isMp3 && !isOgg && !rawContentType.startsWith("audio/")) {
            const preview = buffer.subarray(0, 100).toString("utf8").replace(/\s+/g, " ");
            lastError = `${candidate.method} ${candidate.path} returned non-audio (${rawContentType || "unknown"}): ${preview}`;
            continue;
        }

        // Repair streaming WAV headers (where RIFF/data sizes are 0 or 0xFFFFFFFF) so iOS Safari accepts them
        if (isRiffWav) {
            buffer.writeUInt32LE(buffer.length - 8, 4);
            const dataIdx = buffer.indexOf("data", 12, "ascii");
            if (dataIdx !== -1 && dataIdx + 8 <= buffer.length) {
                buffer.writeUInt32LE(buffer.length - (dataIdx + 8), dataIdx + 4);
            }
        }

        cachedPiperRoute = candidate.key;
        const contentType = isRiffWav
            ? "audio/wav"
            : isMp3
                ? "audio/mpeg"
                : isOgg
                    ? "audio/ogg"
                    : rawContentType;

        return {
            available: true,
            contentType,
            buffer
        };
    }

    throw new Error(`Piper TTS failed (${lastError})`);
}

module.exports = {
    VOICE_TOOLS,
    buildVoiceSystemInstruction,
    executeVoiceTool,
    handleVoiceTurn,
    getVoiceStatus,
    synthesizeSpeech
};
