const { db } = require("./db");
const { deleteGoogleCalendarEvent } = require("./googleCalendar");

const DEDUP_STOP_WORDS = new Set([
    "the", "and", "for", "your", "from", "with", "this", "that", "has", "been",
    "will", "are", "was", "were", "have", "today", "tomorrow", "yesterday",
    "update", "updated", "reminder", "notice", "notification", "alert", "status",
    "re", "fwd", "fw", "scheduled", "event", "task", "item", "items",
    "delivery", "delivered", "deliver", "parcel", "package", "order", "dispatched",
    "dispatch", "arriving", "arrive", "out", "shipped", "shipping", "shipment",
    "courier", "tracking", "confirmed", "confirmation", "expected", "estimated",
    "due", "deadline", "soon", "now", "slot", "window", "time", "date"
]);

function extractReferenceCodes(text) {
    const codes = new Set();
    if (!text || typeof text !== "string") return codes;

    const matches = text.match(/\b[A-Za-z0-9][A-Za-z0-9-]{5,30}\b/g) || [];
    for (const raw of matches) {
        // Ignore ISO dates (YYYY-MM-DD) and timestamps
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw) || /^\d{2}-\d{2}-\d{4}$/.test(raw)) {
            continue;
        }
        const compact = raw.replace(/-/g, "").toUpperCase();
        const digitCount = (compact.match(/\d/g) || []).length;
        if (compact.length >= 6 && digitCount >= 3) {
            codes.add(compact);
        }
    }
    return codes;
}

function normalizeTaskTokens(text) {
    if (!text || typeof text !== "string") return new Set();
    const words = text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !DEDUP_STOP_WORDS.has(w));
    return new Set(words);
}

function daysBetweenIsoDates(dateA, dateB) {
    if (!dateA || !dateB) return Number.POSITIVE_INFINITY;
    const msA = Date.parse(`${dateA}T00:00:00Z`);
    const msB = Date.parse(`${dateB}T00:00:00Z`);
    if (Number.isNaN(msA) || Number.isNaN(msB)) return Number.POSITIVE_INFINITY;
    return Math.abs(Math.round((msA - msB) / (1000 * 60 * 60 * 24)));
}

function findMatchingExistingTask(candidateTask, existingTasks = [], options = {}) {
    if (!candidateTask || !Array.isArray(existingTasks) || existingTasks.length === 0) {
        return null;
    }

    // 1. Direct match via existing task from the exact same Gmail thread
    if (options.threadTaskId) {
        const threadMatch = existingTasks.find((t) => Number(t.id) === Number(options.threadTaskId));
        if (threadMatch) return threadMatch;
    }

    // 2. Shared tracking / order reference code (e.g. Amazon order ID, courier tracking number)
    const candidateCodes = extractReferenceCodes(`${candidateTask.title || ""} ${candidateTask.description || ""}`);
    if (candidateCodes.size > 0) {
        for (const task of existingTasks) {
            const existingCodes = extractReferenceCodes(`${task.title || ""} ${task.description || ""}`);
            for (const code of candidateCodes) {
                if (existingCodes.has(code)) {
                    return task;
                }
            }
        }
    }

    // 3. Normalized title & token similarity on the same date (or within 1 day for exact normalized titles)
    const candidateNormTitle = (candidateTask.title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const candidateTokens = normalizeTaskTokens(candidateTask.title || "");

    let bestMatch = null;
    let bestScore = 0;

    for (const task of existingTasks) {
        const dayDiff = daysBetweenIsoDates(candidateTask.deadline, task.deadline);
        if (dayDiff > 1) continue;

        const existingNormTitle = (task.title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        if (candidateNormTitle && candidateNormTitle === existingNormTitle) {
            return task;
        }

        // Only match by fuzzy token overlap when on the exact same day
        if (dayDiff !== 0) continue;

        const existingTokens = normalizeTaskTokens(task.title || "");
        if (candidateTokens.size === 0 || existingTokens.size === 0) continue;

        let intersection = 0;
        for (const token of candidateTokens) {
            if (existingTokens.has(token)) intersection++;
        }
        if (intersection === 0) continue;

        const union = candidateTokens.size + existingTokens.size - intersection;
        const jaccard = intersection / union;
        const overlap = intersection / Math.min(candidateTokens.size, existingTokens.size);

        const sameOrDefaultTime =
            !candidateTask.start_time ||
            !task.start_time ||
            candidateTask.start_time === task.start_time ||
            candidateTask.start_time === "09:00" ||
            task.start_time === "09:00";

        const isStrongMatch =
            jaccard >= 0.5 ||
            (sameOrDefaultTime && overlap >= 0.75 && jaccard >= 0.4);

        if (isStrongMatch && jaccard > bestScore) {
            bestScore = jaccard;
            bestMatch = task;
        }
    }

    return bestMatch;
}

function mergeTaskUpdate(existingTask, incomingTask, preferIncomingAll = false) {
    const existingStart = existingTask.start_time || "09:00";
    const incomingStart = incomingTask.start_time && /^\d{2}:\d{2}$/.test(incomingTask.start_time)
        ? incomingTask.start_time
        : "";

    let mergedStart = existingStart;
    if (preferIncomingAll) {
        mergedStart = incomingStart || existingStart;
    } else if (incomingStart && (incomingStart !== "09:00" || existingStart === "09:00")) {
        mergedStart = incomingStart;
    }

    const existingTitle = (existingTask.title || "").trim();
    const incomingTitle = (incomingTask.title || "").trim();
    const mergedTitle = preferIncomingAll
        ? (incomingTitle || existingTitle)
        : (incomingTitle.length >= existingTitle.length ? incomingTitle : existingTitle) || existingTitle;

    const existingDesc = (existingTask.description || "").trim();
    const incomingDesc = (incomingTask.description || "").trim();
    let mergedDesc = existingDesc;
    if (preferIncomingAll) {
        mergedDesc = incomingDesc || existingDesc;
    } else if (incomingDesc) {
        if (!existingDesc || incomingDesc.toLowerCase().includes(existingDesc.toLowerCase())) {
            mergedDesc = incomingDesc;
        } else if (!existingDesc.toLowerCase().includes(incomingDesc.toLowerCase())) {
            mergedDesc = `${existingDesc} | Update: ${incomingDesc}`.slice(0, 500);
        }
    }

    const merged = {
        ...existingTask,
        title: mergedTitle,
        description: mergedDesc,
        priority: incomingTask.priority || existingTask.priority || "Low",
        deadline: (incomingTask.deadline && /^\d{4}-\d{2}-\d{2}$/.test(incomingTask.deadline))
            ? incomingTask.deadline
            : existingTask.deadline,
        start_time: mergedStart,
        duration: incomingTask.duration || existingTask.duration || "1",
        colour: incomingTask.colour || existingTask.colour || "#4285f4"
    };

    const hasChanges =
        merged.title !== (existingTask.title || "") ||
        merged.description !== (existingTask.description || "") ||
        merged.priority !== (existingTask.priority || "Low") ||
        merged.deadline !== (existingTask.deadline || "") ||
        merged.start_time !== (existingTask.start_time || "09:00") ||
        String(merged.duration || "1") !== String(existingTask.duration || "1") ||
        (merged.colour || "").toLowerCase() !== (existingTask.colour || "").toLowerCase();

    return { merged, hasChanges };
}

function formatExistingTasksForPrompt(existingTasks = [], refDateIso = "", threadTaskId = null) {
    if (!Array.isArray(existingTasks) || existingTasks.length === 0) {
        return "Existing Scheduled Tasks: (none)";
    }

    // Prioritize tasks from the same thread and tasks within -3 to +60 days of the email date
    const relevant = existingTasks
        .filter((t) => {
            if (threadTaskId && Number(t.id) === Number(threadTaskId)) return true;
            if (!refDateIso || !t.deadline) return true;
            const diff = daysBetweenIsoDates(refDateIso, t.deadline);
            return diff <= 60;
        })
        .slice(0, 40);

    if (relevant.length === 0) {
        return "Existing Scheduled Tasks: (none)";
    }

    const lines = relevant.map((t) => {
        const desc = (t.description || "").replace(/\s+/g, " ").trim().slice(0, 140);
        const threadTag = threadTaskId && Number(t.id) === Number(threadTaskId) ? " [SAME EMAIL THREAD]" : "";
        return `- ID ${t.id}${threadTag} | Title: "${t.title}" | Date: ${t.deadline || "N/A"} | Time: ${t.start_time || "09:00"} | Duration: ${t.duration || "1"}h | Priority: ${t.priority || "Low"} | Details: ${desc || "None"}`;
    });

    return `Existing Scheduled Tasks (check these carefully before creating a new task):\n${lines.join("\n")}`;
}

async function applyEmailTaskDecision({
    emailId,
    threadId,
    subject,
    sender,
    dateHeader,
    taskData,
    activeTasks,
    threadTaskId = null
}) {
    const rawAction = String(taskData?.action || "").toLowerCase();
    const isActionable = Boolean(taskData?.is_actionable_event);
    let action = ["create", "update", "skip", "delete"].includes(rawAction)
        ? rawAction
        : (isActionable ? "create" : "skip");

    const requestedTaskId = Number(taskData?.existing_task_id) || 0;
    let targetTask = requestedTaskId > 0
        ? activeTasks.find((t) => Number(t.id) === requestedTaskId) || null
        : null;

    // Handle explicit cancellation / delete of an existing task
    if (action === "delete") {
        if (!targetTask) {
            targetTask = findMatchingExistingTask(taskData, activeTasks, { threadTaskId });
        }
        if (targetTask) {
            const googleEventId = targetTask.google_event_id;
            await new Promise((resolve, reject) => {
                db.run(`DELETE FROM tasks WHERE id = ?`, [targetTask.id], (err) => {
                    if (err) reject(err);
                    else resolve();
                });
            });

            if (googleEventId) {
                await deleteGoogleCalendarEvent(googleEventId);
            }

            const idx = activeTasks.findIndex((t) => Number(t.id) === Number(targetTask.id));
            if (idx !== -1) activeTasks.splice(idx, 1);

            await new Promise((resolve) => {
                db.run(
                    `INSERT OR REPLACE INTO processed_emails (email_id, thread_id, subject, sender, received_at, task_id, is_event)
                     VALUES (?, ?, ?, ?, ?, NULL, 0)`,
                    [emailId, threadId, subject, sender, dateHeader],
                    () => resolve()
                );
            });

            return { outcome: "deleted", taskId: targetTask.id, task: targetTask };
        }
        action = "skip";
    }

    // Handle skip or non-actionable emails
    if (action === "skip" || (!isActionable && action !== "update")) {
        const linkedId = targetTask ? targetTask.id : (threadTaskId || null);
        await new Promise((resolve) => {
            db.run(
                `INSERT OR REPLACE INTO processed_emails (email_id, thread_id, subject, sender, received_at, task_id, is_event)
                 VALUES (?, ?, ?, ?, ?, ?, 0)`,
                [emailId, threadId, subject, sender, dateHeader, linkedId],
                () => resolve()
            );
        });
        return { outcome: "skipped", taskId: linkedId };
    }

    // If AI asked to update, make sure we have a valid target task; otherwise try deterministic match or fall back to create
    let preferIncomingAll = false;
    if (action === "update") {
        if (!targetTask) {
            targetTask = findMatchingExistingTask(taskData, activeTasks, { threadTaskId });
        }
        if (targetTask) {
            preferIncomingAll = true;
        } else {
            action = "create";
        }
    }

    // Deterministic safety-net: even if AI said "create", check if it clearly duplicates an existing task
    if (action === "create") {
        const duplicateTask = findMatchingExistingTask(taskData, activeTasks, { threadTaskId });
        if (duplicateTask) {
            targetTask = duplicateTask;
            action = "update";
            preferIncomingAll = false;
        }
    }

    if (action === "update" && targetTask) {
        const { merged, hasChanges } = mergeTaskUpdate(targetTask, taskData, preferIncomingAll);

        if (!hasChanges) {
            await new Promise((resolve) => {
                db.run(
                    `INSERT OR REPLACE INTO processed_emails (email_id, thread_id, subject, sender, received_at, task_id, is_event)
                     VALUES (?, ?, ?, ?, ?, ?, 0)`,
                    [emailId, threadId, subject, sender, dateHeader, targetTask.id],
                    () => resolve()
                );
            });
            return { outcome: "skipped", taskId: targetTask.id };
        }

        await new Promise((resolve, reject) => {
            db.run(
                `UPDATE tasks
                 SET title = ?, description = ?, priority = ?, deadline = ?, start_time = ?, duration = ?, colour = ?, source_email_id = ?
                 WHERE id = ?`,
                [
                    merged.title,
                    merged.description,
                    merged.priority,
                    merged.deadline,
                    merged.start_time,
                    merged.duration,
                    merged.colour,
                    emailId,
                    targetTask.id
                ],
                (err) => {
                    if (err) reject(err);
                    else resolve();
                }
            );
        });

        // Keep in-memory activeTasks list in sync for subsequent emails in the same batch
        Object.assign(targetTask, merged, { source_email_id: emailId });

        await new Promise((resolve) => {
            db.run(
                `INSERT OR REPLACE INTO processed_emails (email_id, thread_id, subject, sender, received_at, task_id, is_event)
                 VALUES (?, ?, ?, ?, ?, ?, 1)`,
                [emailId, threadId, subject, sender, dateHeader, targetTask.id],
                () => resolve()
            );
        });

        return {
            outcome: "updated",
            taskId: targetTask.id,
            task: {
                id: targetTask.id,
                title: merged.title,
                description: merged.description,
                priority: merged.priority,
                deadline: merged.deadline,
                start_time: merged.start_time,
                duration: merged.duration,
                colour: merged.colour
            }
        };
    }

    // Create a brand-new task
    if (taskData && taskData.title && taskData.deadline) {
        const description = taskData.description || `From: ${sender}`;
        const priority = taskData.priority || "Low";
        const startTime = taskData.start_time || "09:00";
        const duration = taskData.duration || "1";
        const colour = taskData.colour || "#4285f4";

        const newTaskId = await new Promise((resolve, reject) => {
            db.run(
                `INSERT INTO tasks (title, description, priority, deadline, start_time, duration, colour, source_email_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [taskData.title, description, priority, taskData.deadline, startTime, duration, colour, emailId],
                function (err) {
                    if (err) reject(err);
                    else resolve(this.lastID);
                }
            );
        });

        const createdTask = {
            id: newTaskId,
            title: taskData.title,
            description,
            priority,
            deadline: taskData.deadline,
            start_time: startTime,
            duration,
            colour,
            source_email_id: emailId,
            google_event_id: null
        };
        activeTasks.push(createdTask);

        await new Promise((resolve) => {
            db.run(
                `INSERT OR REPLACE INTO processed_emails (email_id, thread_id, subject, sender, received_at, task_id, is_event)
                 VALUES (?, ?, ?, ?, ?, ?, 1)`,
                [emailId, threadId, subject, sender, dateHeader, newTaskId],
                () => resolve()
            );
        });

        return {
            outcome: "created",
            taskId: newTaskId,
            task: {
                id: newTaskId,
                title: createdTask.title,
                description: createdTask.description,
                priority: createdTask.priority,
                deadline: createdTask.deadline,
                start_time: createdTask.start_time,
                duration: createdTask.duration,
                colour: createdTask.colour
            }
        };
    }

    await new Promise((resolve) => {
        db.run(
            `INSERT OR REPLACE INTO processed_emails (email_id, thread_id, subject, sender, received_at, task_id, is_event)
             VALUES (?, ?, ?, ?, ?, NULL, 0)`,
            [emailId, threadId, subject, sender, dateHeader],
            () => resolve()
        );
    });
    return { outcome: "skipped", taskId: null };
}

module.exports = {
    extractReferenceCodes,
    normalizeTaskTokens,
    daysBetweenIsoDates,
    findMatchingExistingTask,
    mergeTaskUpdate,
    formatExistingTasksForPrompt,
    applyEmailTaskDecision
};
