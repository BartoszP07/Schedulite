const webpush = require("web-push");
const { db, isTestEnv } = require("./db");

const DEFAULT_VAPID_SUBJECT = "mailto:schedulite@bartoszp.dev";
const DEFAULT_GRACE_MINUTES = 5;
const DEFAULT_REPEAT_HOURS = 24;
const WATCHER_INTERVAL_MS = 60 * 1000;
const INITIAL_CHECK_DELAY_MS = 10 * 1000;

let cachedVapidDetails = null;
let overdueWatcherTimer = null;
let overdueInitialTimer = null;
let isCheckingOverdue = false;

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) {
                reject(err);
                return;
            }
            resolve(row || null);
        });
    });
}

function dbAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) {
                reject(err);
                return;
            }
            resolve(Array.isArray(rows) ? rows : []);
        });
    });
}

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) {
                reject(err);
                return;
            }
            resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function resetVapidCacheForTests() {
    cachedVapidDetails = null;
}

async function getAppSetting(key) {
    const row = await dbGet(`SELECT value FROM app_settings WHERE key = ?`, [key]);
    return row ? row.value : null;
}

async function setAppSetting(key, value) {
    await dbRun(
        `INSERT INTO app_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [key, String(value)]
    );
}

async function ensureVapidKeys() {
    if (cachedVapidDetails) {
        return cachedVapidDetails;
    }

    const subject = (process.env.VAPID_SUBJECT || "").trim() || DEFAULT_VAPID_SUBJECT;
    const envPublicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
    const envPrivateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();

    let publicKey = envPublicKey;
    let privateKey = envPrivateKey;

    if (!publicKey || !privateKey) {
        const storedPublic = await getAppSetting("vapid_public_key");
        const storedPrivate = await getAppSetting("vapid_private_key");

        if (storedPublic && storedPrivate) {
            publicKey = storedPublic;
            privateKey = storedPrivate;
        } else {
            const generated = webpush.generateVAPIDKeys();
            publicKey = generated.publicKey;
            privateKey = generated.privateKey;
            await setAppSetting("vapid_public_key", publicKey);
            await setAppSetting("vapid_private_key", privateKey);
        }
    }

    webpush.setVapidDetails(subject, publicKey, privateKey);
    cachedVapidDetails = { publicKey, privateKey, subject };
    return cachedVapidDetails;
}

function isMobileUserAgent(userAgent = "") {
    if (typeof userAgent !== "string") {
        return false;
    }
    const ua = userAgent.trim();
    if (!ua) {
        return false;
    }
    if (/Android|iPhone|iPad|iPod|Mobile|CriOS|FxiOS/i.test(ua)) {
        return true;
    }
    return false;
}

function isExplicitDesktopUserAgent(userAgent = "") {
    if (typeof userAgent !== "string") {
        return false;
    }
    const ua = userAgent.trim();
    if (!ua) {
        return false;
    }
    if (/Windows NT/i.test(ua)) {
        return true;
    }
    if (/X11;\s*(Ubuntu|Fedora|Linux)/i.test(ua) && !/Android/i.test(ua)) {
        return true;
    }
    return false;
}

function validateMobileSubscriptionPayload(body, userAgent = "") {
    if (!body || body.isMobilePwa !== true) {
        return {
            valid: false,
            error: "Push notifications are only enabled for the mobile Home Screen app."
        };
    }

    if (isExplicitDesktopUserAgent(userAgent)) {
        return {
            valid: false,
            error: "Push notifications are only enabled for the mobile Home Screen app."
        };
    }

    const subscription = body.subscription;
    if (!subscription || typeof subscription !== "object") {
        return {
            valid: false,
            error: "Missing push subscription object."
        };
    }

    const endpoint = typeof subscription.endpoint === "string" ? subscription.endpoint.trim() : "";
    const p256dh = typeof subscription.keys?.p256dh === "string" ? subscription.keys.p256dh.trim() : "";
    const auth = typeof subscription.keys?.auth === "string" ? subscription.keys.auth.trim() : "";

    if (!endpoint.startsWith("https://")) {
        return {
            valid: false,
            error: "Push subscription endpoint must use HTTPS."
        };
    }

    if (!p256dh || !auth) {
        return {
            valid: false,
            error: "Push subscription keys (p256dh and auth) are required."
        };
    }

    const deviceLabel = typeof body.deviceLabel === "string" ? body.deviceLabel.trim().slice(0, 80) : "";

    return {
        valid: true,
        data: {
            endpoint,
            p256dh,
            auth,
            isMobilePwa: 1,
            deviceLabel,
            userAgent: typeof userAgent === "string" ? userAgent.trim().slice(0, 255) : ""
        }
    };
}

async function savePushSubscription({ endpoint, p256dh, auth, isMobilePwa = 1, deviceLabel = "", userAgent = "" }) {
    const mobileFlag = isMobilePwa ? 1 : 0;
    await dbRun(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, is_mobile_pwa, device_label, user_agent, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(endpoint) DO UPDATE SET
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             is_mobile_pwa = excluded.is_mobile_pwa,
             device_label = excluded.device_label,
             user_agent = excluded.user_agent,
             updated_at = CURRENT_TIMESTAMP`,
        [endpoint, p256dh, auth, mobileFlag, deviceLabel, userAgent]
    );
}

async function removePushSubscription(endpoint) {
    if (!endpoint || typeof endpoint !== "string") {
        return 0;
    }
    const result = await dbRun(`DELETE FROM push_subscriptions WHERE endpoint = ?`, [endpoint.trim()]);
    return result.changes;
}

async function hasPushSubscription(endpoint) {
    if (!endpoint || typeof endpoint !== "string") {
        return false;
    }
    const row = await dbGet(
        `SELECT id FROM push_subscriptions WHERE endpoint = ? AND is_mobile_pwa = 1`,
        [endpoint.trim()]
    );
    return Boolean(row);
}

async function listMobilePushSubscriptions() {
    return dbAll(`SELECT * FROM push_subscriptions WHERE is_mobile_pwa = 1 ORDER BY id ASC`);
}

function computeTaskEndDate(task) {
    if (!task || typeof task.deadline !== "string") {
        return null;
    }
    const deadlineStr = task.deadline.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deadlineStr)) {
        return null;
    }

    const startTimeStr = typeof task.start_time === "string" ? task.start_time.trim() : "";
    if (/^\d{2}:\d{2}$/.test(startTimeStr)) {
        const taskStart = new Date(`${deadlineStr}T${startTimeStr}:00`);
        if (Number.isNaN(taskStart.getTime())) {
            return null;
        }
        const parsedDuration = parseFloat(task.duration);
        const durationMs = !Number.isNaN(parsedDuration) && parsedDuration > 0
            ? parsedDuration * 60 * 60 * 1000
            : 0;
        return new Date(taskStart.getTime() + durationMs);
    }

    const endOfDay = new Date(`${deadlineStr}T23:59:59`);
    if (Number.isNaN(endOfDay.getTime())) {
        return null;
    }
    return endOfDay;
}

function isTaskOverdue(task, nowDate = new Date(), graceMinutes = DEFAULT_GRACE_MINUTES) {
    const taskEnd = computeTaskEndDate(task);
    if (!taskEnd) {
        return false;
    }
    const safeGraceMins = Math.max(0, Number(graceMinutes) || 0);
    const thresholdMs = taskEnd.getTime() + safeGraceMins * 60 * 1000;
    return nowDate.getTime() >= thresholdMs;
}

function isTaskEligibleForOverduePush(
    task,
    nowDate = new Date(),
    { graceMinutes = DEFAULT_GRACE_MINUTES, repeatHours = DEFAULT_REPEAT_HOURS } = {}
) {
    if (!isTaskOverdue(task, nowDate, graceMinutes)) {
        return false;
    }

    const nowMs = nowDate.getTime();

    if (task.overdue_snoozed_until) {
        const snoozedUntilMs = Date.parse(task.overdue_snoozed_until);
        if (!Number.isNaN(snoozedUntilMs) && snoozedUntilMs > nowMs) {
            return false;
        }
    }

    if (task.overdue_notified_at) {
        const notifiedMs = Date.parse(task.overdue_notified_at);
        if (!Number.isNaN(notifiedMs)) {
            const safeRepeatHours = Number(repeatHours);
            if (Number.isNaN(safeRepeatHours) || safeRepeatHours <= 0) {
                return false;
            }
            const repeatIntervalMs = safeRepeatHours * 60 * 60 * 1000;
            if (nowMs - notifiedMs < repeatIntervalMs) {
                return false;
            }
        }
    }

    return true;
}

async function getOverdueTasks(nowDate = new Date(), graceMinutes = 0) {
    const rows = await dbAll(`SELECT * FROM tasks ORDER BY deadline ASC, id ASC`);
    const overdueList = [];

    for (const row of rows) {
        if (isTaskOverdue(row, nowDate, graceMinutes)) {
            const endDate = computeTaskEndDate(row);
            overdueList.push({
                ...row,
                _endTimestamp: endDate ? endDate.getTime() : 0
            });
        }
    }

    overdueList.sort((a, b) => a._endTimestamp - b._endTimestamp);

    return overdueList.map((item) => {
        const copy = { ...item };
        delete copy._endTimestamp;
        return copy;
    });
}

async function snoozeOverdueTask(taskId, hours = 24, nowDate = new Date()) {
    const numericId = Number(taskId);
    if (!Number.isInteger(numericId) || numericId <= 0) {
        return { found: false, snoozedUntil: null };
    }

    const parsedHours = Number(hours);
    const clampedHours = Number.isNaN(parsedHours)
        ? 24
        : Math.min(168, Math.max(1, parsedHours));
    const snoozedUntil = new Date(nowDate.getTime() + clampedHours * 60 * 60 * 1000).toISOString();

    const result = await dbRun(
        `UPDATE tasks SET overdue_snoozed_until = ? WHERE id = ?`,
        [snoozedUntil, numericId]
    );

    if (result.changes === 0) {
        return { found: false, snoozedUntil: null };
    }

    return { found: true, snoozedUntil };
}

function formatTaskTimeDetail(task) {
    const startTime = typeof task?.start_time === "string" ? task.start_time.trim() : "";
    if (!/^\d{2}:\d{2}$/.test(startTime)) {
        return "";
    }

    const [hoursStr, minsStr] = startTime.split(":");
    const startTotalMins = parseInt(hoursStr, 10) * 60 + parseInt(minsStr, 10);
    const durHours = parseFloat(task.duration);
    const durMins = !Number.isNaN(durHours) && durHours > 0 ? Math.round(durHours * 60) : 0;

    if (durMins <= 0) {
        return ` at ${startTime}`;
    }

    const endTotalMins = (startTotalMins + durMins) % (24 * 60);
    const endHours = String(Math.floor(endTotalMins / 60)).padStart(2, "0");
    const endMins = String(endTotalMins % 60).padStart(2, "0");
    return `, ${startTime}–${endHours}:${endMins}`;
}

function buildOverdueNotificationPayload(eligibleTasks, totalOverdueCount) {
    const list = Array.isArray(eligibleTasks) ? eligibleTasks : [];
    const safeTotal = typeof totalOverdueCount === "number" ? totalOverdueCount : list.length;

    if (list.length === 1) {
        const task = list[0];
        const titleText = task.title || "Untitled Task";
        const timeLabel = formatTaskTimeDetail(task);

        return {
            title: `Did you finish "${titleText}"?`,
            body: `Passed its deadline (${task.deadline}${timeLabel}). Tap to mark complete or clean up.`,
            tag: `schedulite-overdue-${task.id}`,
            icon: "/icons/icon-192.png",
            badge: "/icons/icon-192.png",
            data: {
                type: "task-checkin",
                taskId: task.id,
                taskIds: [task.id],
                url: `/?checkin=${task.id}`,
                overdueCount: safeTotal
            },
            actions: [
                { action: "complete", title: "Completed" },
                { action: "snooze", title: "Not yet" }
            ]
        };
    }

    const firstTask = list[0] || { title: "Untitled Task" };
    const remainingCount = Math.max(0, list.length - 1);
    const otherNoun = remainingCount === 1 ? "task" : "tasks";

    return {
        title: `${list.length} tasks passed their deadline`,
        body: `Did you finish "${firstTask.title}" and ${remainingCount} other ${otherNoun}? Tap to review and clean up.`,
        tag: "schedulite-overdue-batch",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        data: {
            type: "task-checkin-batch",
            taskId: null,
            taskIds: list.map((t) => t.id),
            url: "/?checkin=overdue",
            overdueCount: safeTotal
        }
    };
}

async function getPushTimingSettings() {
    const graceRaw = await getAppSetting("overdue_push_grace_minutes");
    const repeatRaw = await getAppSetting("overdue_push_repeat_hours");

    const graceParsed = Number(graceRaw);
    const repeatParsed = Number(repeatRaw);

    return {
        graceMinutes: graceRaw !== null && !Number.isNaN(graceParsed) ? graceParsed : DEFAULT_GRACE_MINUTES,
        repeatHours: repeatRaw !== null && !Number.isNaN(repeatParsed) ? repeatParsed : DEFAULT_REPEAT_HOURS
    };
}

async function deliverPayloadToSubscription(sub, payloadJson, sendNotificationOverride) {
    const pushSubscription = {
        endpoint: sub.endpoint,
        keys: {
            p256dh: sub.p256dh,
            auth: sub.auth
        }
    };
    const pushOptions = {
        TTL: 3600,
        urgency: "normal"
    };

    if (typeof sendNotificationOverride === "function") {
        await sendNotificationOverride(pushSubscription, payloadJson, pushOptions);
        return;
    }

    await webpush.sendNotification(pushSubscription, payloadJson, pushOptions);
}

async function checkAndSendOverdueNotifications(options = {}) {
    if (isCheckingOverdue) {
        return { checked: false, skipped: true, reason: "already_checking" };
    }

    isCheckingOverdue = true;
    try {
        const nowDate = options.nowDate instanceof Date ? options.nowDate : new Date();
        const subscriptions = await listMobilePushSubscriptions();

        if (subscriptions.length === 0) {
            return {
                checked: true,
                sent: 0,
                removed: 0,
                reason: "no_mobile_subscriptions"
            };
        }

        const storedTiming = await getPushTimingSettings();
        const graceMinutes = options.graceMinutes !== undefined ? options.graceMinutes : storedTiming.graceMinutes;
        const repeatHours = options.repeatHours !== undefined ? options.repeatHours : storedTiming.repeatHours;

        const allTasks = await dbAll(`SELECT * FROM tasks ORDER BY deadline ASC, id ASC`);
        const allOverdue = [];
        const eligibleTasks = [];

        for (const task of allTasks) {
            if (isTaskOverdue(task, nowDate, graceMinutes)) {
                allOverdue.push(task);
                if (isTaskEligibleForOverduePush(task, nowDate, { graceMinutes, repeatHours })) {
                    eligibleTasks.push(task);
                }
            }
        }

        if (eligibleTasks.length === 0) {
            return {
                checked: true,
                sent: 0,
                removed: 0,
                overdueCount: allOverdue.length,
                eligibleCount: 0
            };
        }

        if (typeof options.sendNotificationOverride !== "function") {
            await ensureVapidKeys();
        }

        const payload = buildOverdueNotificationPayload(eligibleTasks, allOverdue.length);
        const payloadJson = JSON.stringify(payload);

        let sentCount = 0;
        let removedCount = 0;

        for (const sub of subscriptions) {
            try {
                await deliverPayloadToSubscription(sub, payloadJson, options.sendNotificationOverride);
                sentCount += 1;
            } catch (err) {
                const statusCode = Number(err?.statusCode);
                if (statusCode === 404 || statusCode === 410) {
                    await removePushSubscription(sub.endpoint);
                    removedCount += 1;
                } else {
                    console.error("[Push] Failed to deliver overdue notification:", err?.message || err);
                }
            }
        }

        if (sentCount > 0) {
            const notifiedTimestamp = nowDate.toISOString();
            for (const task of eligibleTasks) {
                await dbRun(
                    `UPDATE tasks SET overdue_notified_at = ? WHERE id = ?`,
                    [notifiedTimestamp, task.id]
                );
            }
        }

        return {
            checked: true,
            sent: sentCount,
            removed: removedCount,
            overdueCount: allOverdue.length,
            eligibleCount: eligibleTasks.length,
            taskIds: eligibleTasks.map((t) => t.id)
        };
    } finally {
        isCheckingOverdue = false;
    }
}

async function sendTestPushNotification(endpoint, options = {}) {
    const cleanEndpoint = typeof endpoint === "string" ? endpoint.trim() : "";
    if (!cleanEndpoint) {
        return { found: false, sent: false, removed: false, error: "Endpoint is required." };
    }

    const sub = await dbGet(
        `SELECT * FROM push_subscriptions WHERE endpoint = ? AND is_mobile_pwa = 1`,
        [cleanEndpoint]
    );

    if (!sub) {
        return { found: false, sent: false, removed: false, error: "Mobile push subscription not found." };
    }

    if (typeof options.sendNotificationOverride !== "function") {
        await ensureVapidKeys();
    }

    const overdueTasks = await getOverdueTasks(new Date(), 0);
    const payload = {
        title: "Schedulite Alerts Active",
        body: "You'll be asked when tasks pass their deadline so you can clean them up.",
        tag: "schedulite-test",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        data: {
            type: "test",
            url: "/",
            overdueCount: overdueTasks.length
        }
    };

    try {
        await deliverPayloadToSubscription(sub, JSON.stringify(payload), options.sendNotificationOverride);
        return { found: true, sent: true, removed: false };
    } catch (err) {
        const statusCode = Number(err?.statusCode);
        if (statusCode === 404 || statusCode === 410) {
            await removePushSubscription(sub.endpoint);
            return { found: true, sent: false, removed: true, error: "Subscription expired and was removed." };
        }
        throw err;
    }
}

function startOverdueNotificationWatcher() {
    if (overdueWatcherTimer) {
        clearInterval(overdueWatcherTimer);
        overdueWatcherTimer = null;
    }
    if (overdueInitialTimer) {
        clearTimeout(overdueInitialTimer);
        overdueInitialTimer = null;
    }

    if (isTestEnv) {
        return;
    }

    console.log("[Push] Overdue task notification watcher started (checks every 60s).");

    overdueInitialTimer = setTimeout(async () => {
        try {
            await checkAndSendOverdueNotifications();
        } catch (err) {
            console.error("[Push] Initial overdue check error:", err.message);
        }
    }, INITIAL_CHECK_DELAY_MS);

    overdueWatcherTimer = setInterval(async () => {
        try {
            await checkAndSendOverdueNotifications();
        } catch (err) {
            console.error("[Push] Periodic overdue check error:", err.message);
        }
    }, WATCHER_INTERVAL_MS);
}

module.exports = {
    DEFAULT_VAPID_SUBJECT,
    DEFAULT_GRACE_MINUTES,
    DEFAULT_REPEAT_HOURS,
    ensureVapidKeys,
    resetVapidCacheForTests,
    isMobileUserAgent,
    validateMobileSubscriptionPayload,
    savePushSubscription,
    removePushSubscription,
    hasPushSubscription,
    listMobilePushSubscriptions,
    computeTaskEndDate,
    isTaskOverdue,
    isTaskEligibleForOverduePush,
    getOverdueTasks,
    snoozeOverdueTask,
    buildOverdueNotificationPayload,
    checkAndSendOverdueNotifications,
    sendTestPushNotification,
    startOverdueNotificationWatcher
};
