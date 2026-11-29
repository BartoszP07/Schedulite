const { db } = require("./db");
const {
    calendar,
    getGoogleAuthState,
    isGoogleAuthError,
    markGoogleTokenExpired
} = require("./googleAuth");

const syncingTaskIds = new Set();

// Official Google Calendar event palette (colorId "1" to "11")
const GOOGLE_CALENDAR_COLORS = [
    { id: "1", hex: "#7986cb" }, // Lavender
    { id: "2", hex: "#33b679" }, // Sage
    { id: "3", hex: "#8e24aa" }, // Grape
    { id: "4", hex: "#e67c73" }, // Flamingo
    { id: "5", hex: "#f6bf26" }, // Banana
    { id: "6", hex: "#f4511e" }, // Tangerine
    { id: "7", hex: "#039be5" }, // Peacock
    { id: "8", hex: "#616161" }, // Graphite
    { id: "9", hex: "#3f51b5" }, // Blueberry
    { id: "10", hex: "#0b8043" }, // Basil
    { id: "11", hex: "#d50000" }  // Tomato
];

function hexToRgb(hex) {
    const clean = (hex || "").replace("#", "");
    if (!/^[0-9A-Fa-f]{6}$/.test(clean)) return null;
    return {
        r: parseInt(clean.slice(0, 2), 16),
        g: parseInt(clean.slice(2, 4), 16),
        b: parseInt(clean.slice(4, 6), 16)
    };
}

function getGoogleCalendarColorId(colourHex, fallbackPriority) {
    const targetRgb = hexToRgb(colourHex);
    if (targetRgb) {
        let bestId = "7";
        let minDistance = Number.POSITIVE_INFINITY;
        for (const palette of GOOGLE_CALENDAR_COLORS) {
            const rgb = hexToRgb(palette.hex);
            const dist =
                (targetRgb.r - rgb.r) ** 2 +
                (targetRgb.g - rgb.g) ** 2 +
                (targetRgb.b - rgb.b) ** 2;
            if (dist < minDistance) {
                minDistance = dist;
                bestId = palette.id;
            }
        }
        return bestId;
    }

    const normalized = (fallbackPriority || "Low").toLowerCase();
    if (normalized === "high") return "11";
    if (normalized === "medium") return "5";
    return "10";
}

function buildCalendarEventResource(task) {
    const durationHours = Math.max(0.25, parseFloat(task.duration) || 1);
    const startTimeStr = task.start_time && /^\d{2}:\d{2}$/.test(task.start_time) ? task.start_time : "09:00";
    const startDate = new Date(`${task.deadline}T${startTimeStr}:00`);
    const validStart = !Number.isNaN(startDate.getTime()) ? startDate : new Date();
    const endDate = new Date(validStart.getTime() + durationHours * 60 * 60 * 1000);

    const resource = {
        summary: task.title,
        description: `${task.description || ""}\n\nPriority: ${task.priority || "Low"}\nStart Time: ${startTimeStr}\nDuration: ${task.duration} hours`.trim(),
        colorId: getGoogleCalendarColorId(task.colour, task.priority),
        start: {
            dateTime: validStart.toISOString()
        },
        end: {
            dateTime: endDate.toISOString()
        },
        extendedProperties: {
            private: {
                scheduliteTaskId: String(task.id),
                scheduliteSource: task.is_planner_task ? "week-planner" : "manual"
            }
        }
    };

    if (task.location && typeof task.location === "string" && task.location.trim()) {
        resource.location = task.location.trim();
    }

    return resource;
}

async function listGoogleCalendarEvents(timeMinIso, timeMaxIso) {
    if (!getGoogleAuthState().isGoogleConnected) {
        return { connected: false, expired: false, events: [] };
    }

    try {
        const response = await calendar.events.list({
            calendarId: "primary",
            timeMin: timeMinIso,
            timeMax: timeMaxIso,
            singleEvents: true,
            orderBy: "startTime",
            maxResults: 250
        });

        const rawItems = Array.isArray(response?.data?.items) ? response.data.items : [];
        const events = rawItems
            .filter((item) => item && item.status !== "cancelled")
            .map((item) => {
                const startDateTime = item.start?.dateTime || "";
                const startDateOnly = item.start?.date || "";
                const endDateTime = item.end?.dateTime || "";
                const endDateOnly = item.end?.date || "";
                const privateProps = item.extendedProperties?.private || {};

                return {
                    id: item.id || "",
                    summary: item.summary || "(Busy)",
                    description: item.description || "",
                    location: item.location || "",
                    start: startDateTime || startDateOnly,
                    end: endDateTime || endDateOnly,
                    isAllDay: Boolean(startDateOnly && !startDateTime),
                    scheduliteTaskId: privateProps.scheduliteTaskId || null,
                    scheduliteSource: privateProps.scheduliteSource || null
                };
            });

        return { connected: true, expired: false, events };
    } catch (error) {
        if (isGoogleAuthError(error)) {
            markGoogleTokenExpired();
            console.warn("Google Calendar token expired or revoked while listing events.");
            return { connected: false, expired: true, events: [], error: error.message };
        }

        console.error("Error listing Google Calendar events:", error.message);
        return { connected: true, expired: false, events: [], error: error.message };
    }
}

async function syncTaskWithGoogleCalendar(taskId) {
    if (!getGoogleAuthState().isGoogleConnected) return;
    const numericId = Number(taskId);
    if (syncingTaskIds.has(numericId)) return;
    syncingTaskIds.add(numericId);

    try {
        const task = await new Promise((resolve, reject) => {
            db.get(`SELECT * FROM tasks WHERE id = ?`, [numericId], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });

        if (!task) return;

        const eventResource = buildCalendarEventResource(task);

        // If task already has a google_event_id, update existing event to avoid duplicates
        if (task.google_event_id) {
            try {
                await calendar.events.update({
                    calendarId: "primary",
                    eventId: task.google_event_id,
                    requestBody: eventResource
                });
                return;
            } catch (updateErr) {
                if (isGoogleAuthError(updateErr)) {
                    markGoogleTokenExpired();
                    console.warn("Google Calendar token expired or revoked during event update.");
                    return;
                }
                const status = updateErr?.code || updateErr?.response?.status;
                // Only create a new event if the old one was deleted from Google Calendar (404 / 410)
                if (status !== 404 && status !== 410) {
                    console.error(`Error updating Google Calendar event for task ${numericId}:`, updateErr.message);
                    return;
                }
            }
        }

        // Check Google Calendar by private extendedProperty first to prevent duplicates
        const existingList = await calendar.events.list({
            calendarId: "primary",
            privateExtendedProperty: `scheduliteTaskId=${numericId}`,
            maxResults: 1
        });

        if (existingList.data.items && existingList.data.items.length > 0) {
            const existingEventId = existingList.data.items[0].id;
            await calendar.events.update({
                calendarId: "primary",
                eventId: existingEventId,
                requestBody: eventResource
            });
            db.run(`UPDATE tasks SET google_event_id = ? WHERE id = ?`, [existingEventId, numericId]);
            return;
        }

        // Insert new Google Calendar event and save its google_event_id
        const created = await calendar.events.insert({
            calendarId: "primary",
            requestBody: eventResource
        });

        const newEventId = created.data.id;
        if (newEventId) {
            db.run(`UPDATE tasks SET google_event_id = ? WHERE id = ?`, [newEventId, numericId]);
        }
    } catch (error) {
        if (isGoogleAuthError(error)) {
            markGoogleTokenExpired();
            console.warn(`Google Calendar token expired or revoked while syncing task ${numericId}.`);
        } else {
            console.error(`Error syncing task ${numericId} with Google Calendar:`, error.message);
        }
    } finally {
        syncingTaskIds.delete(numericId);
    }
}

async function deleteGoogleCalendarEvent(googleEventId) {
    if (!getGoogleAuthState().isGoogleConnected || !googleEventId) return;
    try {
        await calendar.events.delete({
            calendarId: "primary",
            eventId: googleEventId
        });
    } catch (error) {
        if (isGoogleAuthError(error)) {
            markGoogleTokenExpired();
            console.warn("Google Calendar token expired or revoked during event deletion.");
            return;
        }
        const status = error?.code || error?.response?.status;
        if (status !== 404 && status !== 410) {
            console.error("Error deleting Google Calendar event:", error.message);
        }
    }
}

function syncAllUnsyncedTasks() {
    if (!getGoogleAuthState().isGoogleConnected) return;
    db.all(`SELECT id FROM tasks WHERE google_event_id IS NULL OR google_event_id = ''`, [], async (err, rows) => {
        if (err || !Array.isArray(rows)) return;
        for (const row of rows) {
            await syncTaskWithGoogleCalendar(row.id);
        }
    });
}

module.exports = {
    GOOGLE_CALENDAR_COLORS,
    hexToRgb,
    getGoogleCalendarColorId,
    buildCalendarEventResource,
    listGoogleCalendarEvents,
    syncTaskWithGoogleCalendar,
    deleteGoogleCalendarEvent,
    syncAllUnsyncedTasks
};
