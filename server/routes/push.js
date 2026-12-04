const express = require("express");
const {
    ensureVapidKeys,
    validateMobileSubscriptionPayload,
    savePushSubscription,
    removePushSubscription,
    hasPushSubscription,
    listMobilePushSubscriptions,
    getOverdueTasks,
    snoozeOverdueTask,
    sendTestPushNotification
} = require("../pushNotifications");

const router = express.Router();

router.get("/api/push/public-key", async (req, res) => {
    try {
        const { publicKey } = await ensureVapidKeys();
        res.json({ publicKey, enabled: true });
    } catch (err) {
        res.status(500).json({ error: err.message || "Failed to load VAPID public key." });
    }
});

router.get("/api/push/status", async (req, res) => {
    try {
        const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint.trim() : "";
        const subscriptions = await listMobilePushSubscriptions();
        const overdueTasks = await getOverdueTasks(new Date(), 0);

        let subscribed = false;
        if (endpoint) {
            subscribed = await hasPushSubscription(endpoint);
        }

        res.json({
            subscribed,
            subscriptionCount: subscriptions.length,
            overdueCount: overdueTasks.length
        });
    } catch (err) {
        res.status(500).json({ error: err.message || "Failed to load push status." });
    }
});

router.post("/api/push/subscribe", async (req, res) => {
    try {
        const userAgent = req.get("user-agent") || "";
        const validation = validateMobileSubscriptionPayload(req.body, userAgent);

        if (!validation.valid) {
            return res.status(400).json({
                success: false,
                error: validation.error
            });
        }

        await savePushSubscription(validation.data);
        res.json({
            success: true,
            subscribed: true
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            error: err.message || "Failed to save push subscription."
        });
    }
});

router.post("/api/push/unsubscribe", async (req, res) => {
    try {
        const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
        if (!endpoint) {
            return res.status(400).json({
                success: false,
                error: "Push subscription endpoint is required."
            });
        }

        await removePushSubscription(endpoint);
        res.json({
            success: true,
            subscribed: false
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            error: err.message || "Failed to remove push subscription."
        });
    }
});

router.post("/api/push/test", async (req, res) => {
    try {
        const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
        if (!endpoint) {
            return res.status(400).json({
                success: false,
                error: "Push subscription endpoint is required."
            });
        }

        const result = await sendTestPushNotification(endpoint);
        if (!result.found) {
            return res.status(404).json({
                success: false,
                error: result.error || "Mobile push subscription not found."
            });
        }

        if (!result.sent) {
            return res.status(410).json({
                success: false,
                removed: result.removed,
                error: result.error || "Push subscription expired."
            });
        }

        res.json({
            success: true,
            sent: true
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            error: err.message || "Failed to send test notification."
        });
    }
});

router.get("/api/push/overdue-tasks", async (req, res) => {
    try {
        const tasks = await getOverdueTasks(new Date(), 0);
        res.json({ tasks });
    } catch (err) {
        res.status(500).json({ error: err.message || "Failed to load overdue tasks." });
    }
});

router.post("/api/push/tasks/:id/snooze", async (req, res) => {
    try {
        const hours = req.body && req.body.hours !== undefined ? Number(req.body.hours) : 24;
        const result = await snoozeOverdueTask(req.params.id, hours, new Date());

        if (!result.found) {
            return res.status(404).json({
                success: false,
                error: "Task not found."
            });
        }

        res.json({
            success: true,
            snoozedUntil: result.snoozedUntil
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            error: err.message || "Failed to snooze task."
        });
    }
});

module.exports = router;
