const { GoogleGenAI, Type } = require("@google/genai");
const { db, isTestEnv, getEmailCategoriesCache } = require("./db");
const {
    oauth2Client,
    gmail,
    getGoogleAuthState,
    isGoogleAuthError,
    markGoogleTokenExpired
} = require("./googleAuth");
const { syncTaskWithGoogleCalendar } = require("./googleCalendar");
const {
    formatExistingTasksForPrompt,
    applyEmailTaskDecision
} = require("./emailDeduplication");

const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY || "test-gemini-key"
});

// JSON Schema defining what the model MUST return
const TaskExtractionSchema = {
    type: Type.OBJECT,
    properties: {
        is_actionable_event: {
            type: Type.BOOLEAN,
            description: "True if this email contains a concrete deadline, delivery, meeting, scheduled event, or an update/cancellation to an existing scheduled task. False for newsletters, spam, receipts without delivery dates, or general chatter."
        },
        action: {
            type: Type.STRING,
            enum: ["create", "update", "skip", "delete"],
            description: "'create' for a brand-new event not already in Existing Scheduled Tasks; 'update' if this email updates, reschedules, narrows the time window, or adds tracking/details to an existing task; 'skip' if not actionable OR if it is a redundant duplicate/reminder of an existing task with no meaningful new details; 'delete' ONLY if the email explicitly confirms an existing scheduled event/order/meeting was cancelled."
        },
        existing_task_id: {
            type: Type.INTEGER,
            description: "Numeric ID of the matching task from Existing Scheduled Tasks when action is 'update', 'skip' (duplicate), or 'delete'. Set to 0 when action is 'create' or no existing task matches."
        },
        title: {
            type: Type.STRING,
            description: "Concise title for the task (e.g. 'Amazon: Mechanical Keyboard Delivery' or 'Coursework 1 Submission')"
        },
        description: {
            type: Type.STRING,
            description: "Relevant details: tracking numbers, location, meeting links, or submission notes."
        },
        priority: {
            type: Type.STRING,
            enum: ["High", "Medium", "Low"],
            description: "High for academic deadlines/exams, Medium for meetings/calls, Low for deliveries/general."
        },
        deadline: {
            type: Type.STRING,
            description: "Due date or event date in YYYY-MM-DD format based on reference date."
        },
        start_time: {
            type: Type.STRING,
            description: "Start time in 24h format HH:MM. Default to 09:00 if not specified."
        },
        duration: {
            type: Type.STRING,
            description: "Duration in hours as a string (e.g. '1', '0.5', '2'). Default '1'."
        },
        colour: {
            type: Type.STRING,
            enum: [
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
            ],
            description: "Pick the colour matching the category based on the user's category rules."
        }
    },
    required: ["is_actionable_event", "action", "existing_task_id", "title", "priority", "deadline", "start_time", "duration", "colour"],
    propertyOrdering: ["is_actionable_event", "action", "existing_task_id", "title", "description", "priority", "deadline", "start_time", "duration", "colour"]
};

let autoSyncTimer = null;
let autoSyncIntervalMins = 15;
let isEmailSyncInProgress = false;

function getAutoSyncInterval() {
    return autoSyncIntervalMins;
}

function getIsEmailSyncInProgress() {
    return isEmailSyncInProgress;
}

function updateAutoSyncTimer(intervalMins) {
    if (autoSyncTimer) {
        clearInterval(autoSyncTimer);
        autoSyncTimer = null;
    }

    autoSyncIntervalMins = Math.max(0, parseInt(intervalMins, 10) || 0);
    if (isTestEnv || autoSyncIntervalMins <= 0) return;

    console.log(`[Auto-Sync] Email background scan scheduled every ${autoSyncIntervalMins} minute(s).`);
    autoSyncTimer = setInterval(async () => {
        const { isGoogleConnected, isGoogleTokenExpired } = getGoogleAuthState();
        if (isGoogleConnected && !isGoogleTokenExpired && !isEmailSyncInProgress) {
            console.log("[Auto-Sync] Running background scan for new emails...");
            try {
                await syncRecentEmails({ daysBack: 2 });
            } catch (err) {
                console.error("[Auto-Sync] Background scan error:", err.message);
            }
        }
    }, autoSyncIntervalMins * 60 * 1000);
}

// --- Email Payload Parsing Helpers ---

function decodeBase64Url(base64UrlStr) {
    if (!base64UrlStr || typeof base64UrlStr !== "string") return "";
    try {
        const normalized = base64UrlStr.replace(/-/g, "+").replace(/_/g, "/");
        return Buffer.from(normalized, "base64").toString("utf8");
    } catch (_) {
        return "";
    }
}

function getHeader(headers = [], name = "") {
    if (!Array.isArray(headers) || !name) return "";
    const target = name.toLowerCase();
    const found = headers.find((h) => (h.name || "").toLowerCase() === target);
    return found ? found.value : "";
}

function cleanHtmlContent(rawHtml) {
    if (!rawHtml || typeof rawHtml !== "string") return "";
    return rawHtml
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .replace(/\s+([.,!?;:])/g, "$1")
        .trim();
}

function extractTextFromParts(parts = []) {
    let text = "";
    for (const part of parts) {
        if (part.mimeType === "text/plain" && part.body && part.body.data) {
            text += decodeBase64Url(part.body.data) + "\n";
        } else if (part.mimeType === "text/html" && !text && part.body && part.body.data) {
            const rawHtml = decodeBase64Url(part.body.data);
            text += cleanHtmlContent(rawHtml) + "\n";
        } else if (part.parts && Array.isArray(part.parts)) {
            text += extractTextFromParts(part.parts) + "\n";
        }
    }
    return text.trim();
}

function extractEmailContent(messagePayload) {
    if (!messagePayload) return "";
    if (messagePayload.body && messagePayload.body.data) {
        const raw = decodeBase64Url(messagePayload.body.data);
        if (messagePayload.mimeType === "text/html") {
            return cleanHtmlContent(raw);
        }
        return raw.trim();
    }
    if (messagePayload.parts && Array.isArray(messagePayload.parts)) {
        return extractTextFromParts(messagePayload.parts);
    }
    return "";
}

async function extractTaskFromEmail(subject, body, emailDateStr, existingTasks = [], threadTaskId = null) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        throw new Error("GEMINI_API_KEY is not configured.");
    }

    const refDate = emailDateStr ? new Date(emailDateStr) : new Date();
    const validRef = !isNaN(refDate.getTime()) ? refDate : new Date();
    const todayIso = validRef.toISOString().split("T")[0];
    const dayOfWeek = validRef.toLocaleDateString("en-GB", { weekday: "long" });

    const truncatedBody = (body || "").slice(0, 3500);

    const configuredCategories = getEmailCategoriesCache();
    const rulesText = configuredCategories.length > 0
        ? configuredCategories.map((c) =>
            `- "${c.colour}": ${c.label}${c.description ? ` (${c.description})` : ""}`
        ).join("\n")
        : `- "#4285f4": Default colour for all events`;

    const existingTasksBlock = formatExistingTasksForPrompt(existingTasks, todayIso, threadTaskId);
    const threadNote = threadTaskId
        ? `\nThread Context: An earlier email in this same Gmail thread is already linked to Existing Task ID ${threadTaskId}.\n`
        : "";

    const prompt = `
Reference Date (when email was received): ${todayIso} (${dayOfWeek})

${existingTasksBlock}
${threadNote}
Email Subject: ${subject || "(No Subject)"}
Email Content:
${truncatedBody}
    `.trim();

    const config = {
        systemInstruction: `You are an intelligent scheduling assistant for Schedulite.
Analyze the email and determine if it represents an actionable deadline, scheduled meeting, package delivery, appointment, flight/train, academic assessment/submission, OR an update/cancellation to one of the Existing Scheduled Tasks.
Resolve all relative dates ('tomorrow', 'this Friday', 'next Monday', 'in 3 days') relative to the Reference Date provided.
If it is a promotional newsletter, sales discount blast, routine marketing, invoice/receipt without a delivery date, social media digest, or general conversation without an event or deadline, set is_actionable_event to false and action to "skip" with existing_task_id 0.

CRITICAL DEDUPLICATION & UPDATE RULES:
Companies frequently send multiple emails for the same delivery, booking, or event (e.g. order confirmation -> dispatched -> out for delivery -> 1-hour delivery slot -> reminder).
1. ALWAYS check Existing Scheduled Tasks first before setting action to "create".
2. If this email is about the SAME delivery, order, meeting, appointment, or deadline as an existing task:
   - Set existing_task_id to that task's numeric ID.
   - If the email gives newer or more specific info (such as a narrower time window like 14:00-15:00 instead of default 09:00, a rescheduled date/time, a tracking number, or updated status), set action to "update" and return the complete merged task fields (preserve useful details like item name, specific start_time, or tracking number from the existing task if this update email omits them).
   - If the email is a duplicate or reminder with no meaningful new scheduling information, set action to "skip" and is_actionable_event to false.
   - If the email explicitly confirms that the existing event/order/meeting has been CANCELLED, set action to "delete" and is_actionable_event to true.
3. Only set action to "create" (with existing_task_id: 0) when this is genuinely a brand-new, distinct event not already covered by Existing Scheduled Tasks.

For colour, choose strictly based on the user-configured category rules:
${rulesText}`.trim(),
        responseMimeType: "application/json",
        responseJsonSchema: TaskExtractionSchema
    };

    try {
        const response = await ai.models.generateContent({
            model: "gemini-3.5-flash-lite",
            contents: prompt,
            config
        });
        if (!response || !response.text) return null;
        return JSON.parse(response.text);
    } catch (err) {
        console.warn("gemini-3.5-flash-lite call failed, trying gemini-3.8-flash fallback:", err.message);
        const response = await ai.models.generateContent({
            model: "gemini-3.8-flash",
            contents: prompt,
            config
        });
        if (!response || !response.text) return null;
        return JSON.parse(response.text);
    }
}

async function syncRecentEmails(options = {}) {
    if (!getGoogleAuthState().isGoogleConnected) {
        return { success: false, reason: "Google account not connected", scanned: 0, scheduled: 0, updated: 0, deleted: 0, tasks: [], updatedTasks: [] };
    }

    const scopeStr = String(oauth2Client.credentials?.scope || "");
    if (!scopeStr.includes("gmail.readonly")) {
        return {
            success: false,
            needsReauth: true,
            reason: "Gmail permission not granted yet. Please click 'Enable Gmail Access' in the header to authorize email scanning.",
            error: "insufficient_scope",
            scanned: 0,
            scheduled: 0,
            updated: 0,
            deleted: 0,
            tasks: [],
            updatedTasks: []
        };
    }

    if (isEmailSyncInProgress) {
        return { success: false, reason: "Sync already in progress. Please wait a moment.", scanned: 0, scheduled: 0, updated: 0, deleted: 0, tasks: [], updatedTasks: [] };
    }

    isEmailSyncInProgress = true;

    try {
        const daysBack = Number(options.daysBack) || 7;
        const maxResults = Math.min(Number(options.maxResults) || 20, 50);

        const query = options.query || `newer_than:${daysBack}d (deadline OR "due date" OR delivery OR "out for delivery" OR dispatched OR arriving OR meeting OR assignment OR coursework OR appointment OR scheduled)`;

        const listRes = await gmail.users.messages.list({
            userId: "me",
            q: query,
            maxResults
        });

        const messageSummaries = listRes.data?.messages || [];
        if (messageSummaries.length === 0) {
            return { success: true, scanned: 0, scheduled: 0, updated: 0, deleted: 0, tasks: [], updatedTasks: [] };
        }

        // Load all active scheduled tasks once and keep updated in-memory during this sync batch
        const activeTasks = await new Promise((resolve, reject) => {
            db.all(`SELECT * FROM tasks ORDER BY deadline ASC`, [], (err, rows) => {
                if (err) reject(err);
                else resolve(rows || []);
            });
        });

        // Process oldest emails first so follow-up update emails naturally update earlier ones
        const chronologicalMessages = [...messageSummaries].reverse();

        const newTasksScheduled = [];
        const updatedTasksList = [];
        const deletedTaskIds = [];
        const calendarSyncIds = new Set();
        let scannedCount = 0;

        for (const summary of chronologicalMessages) {
            const emailId = summary.id;
            const threadId = summary.threadId;

            const alreadyProcessed = await new Promise((resolve) => {
                db.get(`SELECT email_id FROM processed_emails WHERE email_id = ?`, [emailId], (err, row) => {
                    resolve(Boolean(row));
                });
            });

            if (alreadyProcessed) {
                continue;
            }

            scannedCount++;

            const msg = await gmail.users.messages.get({
                userId: "me",
                id: emailId,
                format: "full"
            });

            const headers = msg.data?.payload?.headers || [];
            const subject = getHeader(headers, "Subject") || "(No Subject)";
            const sender = getHeader(headers, "From") || "";
            const dateHeader = getHeader(headers, "Date") || "";
            const body = extractEmailContent(msg.data?.payload);

            // Check if an earlier email in the same thread already created/updated a still-active task
            let threadTaskId = null;
            if (threadId) {
                const threadRow = await new Promise((resolve) => {
                    db.get(
                        `SELECT task_id FROM processed_emails WHERE thread_id = ? AND task_id IS NOT NULL ORDER BY processed_at DESC LIMIT 1`,
                        [threadId],
                        (err, row) => resolve(row || null)
                    );
                });
                if (threadRow && activeTasks.some((t) => Number(t.id) === Number(threadRow.task_id))) {
                    threadTaskId = Number(threadRow.task_id);
                }
            }

            try {
                const taskData = await extractTaskFromEmail(subject, body, dateHeader, activeTasks, threadTaskId);
                const decision = await applyEmailTaskDecision({
                    emailId,
                    threadId,
                    subject,
                    sender,
                    dateHeader,
                    taskData,
                    activeTasks,
                    threadTaskId
                });

                if (decision.outcome === "created" && decision.task) {
                    newTasksScheduled.push(decision.task);
                    calendarSyncIds.add(decision.taskId);
                } else if (decision.outcome === "updated" && decision.task) {
                    const existingNewIdx = newTasksScheduled.findIndex((t) => t.id === decision.taskId);
                    if (existingNewIdx !== -1) {
                        newTasksScheduled[existingNewIdx] = decision.task;
                    } else {
                        const existingUpdIdx = updatedTasksList.findIndex((t) => t.id === decision.taskId);
                        if (existingUpdIdx !== -1) {
                            updatedTasksList[existingUpdIdx] = decision.task;
                        } else {
                            updatedTasksList.push(decision.task);
                        }
                    }
                    calendarSyncIds.add(decision.taskId);
                } else if (decision.outcome === "deleted" && decision.taskId) {
                    deletedTaskIds.push(decision.taskId);
                    calendarSyncIds.delete(decision.taskId);
                }
            } catch (err) {
                console.error(`Error processing email ${emailId}:`, err.message);
            }
        }

        // Sync each created/updated task with Google Calendar once with its final merged state
        for (const taskId of calendarSyncIds) {
            await syncTaskWithGoogleCalendar(taskId);
        }

        return {
            success: true,
            scanned: scannedCount,
            scheduled: newTasksScheduled.length,
            updated: updatedTasksList.length,
            deleted: deletedTaskIds.length,
            tasks: newTasksScheduled,
            updatedTasks: updatedTasksList
        };
    } catch (error) {
        if (isGoogleAuthError(error)) {
            markGoogleTokenExpired();
        }
        console.error("Error in syncRecentEmails:", error.message);
        return { success: false, reason: error.message, error: error.message, scanned: 0, scheduled: 0, updated: 0, deleted: 0, tasks: [], updatedTasks: [] };
    } finally {
        isEmailSyncInProgress = false;
    }
}

module.exports = {
    TaskExtractionSchema,
    decodeBase64Url,
    getHeader,
    cleanHtmlContent,
    extractTextFromParts,
    extractEmailContent,
    extractTaskFromEmail,
    syncRecentEmails,
    updateAutoSyncTimer,
    getAutoSyncInterval,
    getIsEmailSyncInProgress
};
