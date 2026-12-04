self.addEventListener("install", () => {
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
    if (!event.data) {
        return;
    }

    let payload = {};
    try {
        payload = event.data.json();
    } catch (_) {
        payload = {
            title: "Schedulite Task Reminder",
            body: event.data.text()
        };
    }

    const title = payload.title || "Schedulite Task Reminder";
    const data = payload.data && typeof payload.data === "object" ? payload.data : {};

    const notificationOptions = {
        body: payload.body || "Tap to review overdue tasks.",
        icon: payload.icon || "/icons/icon-192.png",
        badge: payload.badge || "/icons/icon-192.png",
        tag: payload.tag || "schedulite-overdue",
        renotify: true,
        data
    };

    if (Array.isArray(payload.actions) && payload.actions.length > 0) {
        notificationOptions.actions = payload.actions;
    }

    const showPromise = self.registration.showNotification(title, notificationOptions);

    const badgePromise = (async () => {
        if (
            self.navigator &&
            typeof self.navigator.setAppBadge === "function" &&
            typeof data.overdueCount === "number"
        ) {
            try {
                if (data.overdueCount > 0) {
                    await self.navigator.setAppBadge(data.overdueCount);
                } else if (typeof self.navigator.clearAppBadge === "function") {
                    await self.navigator.clearAppBadge();
                }
            } catch (_) {
                // App badging is optional and may not be supported in all browsers
            }
        }
    })();

    event.waitUntil(Promise.all([showPromise, badgePromise]));
});

async function notifyOpenClients(messagePayload) {
    const windowClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true
    });

    for (const client of windowClients) {
        if (client.url && client.url.startsWith(self.location.origin)) {
            client.postMessage(messagePayload);
        }
    }
    return windowClients;
}

self.addEventListener("notificationclick", (event) => {
    const notification = event.notification;
    const data = notification && notification.data && typeof notification.data === "object"
        ? notification.data
        : {};
    const action = event.action || "";

    notification.close();

    if (action === "complete" && data.taskId) {
        event.waitUntil((async () => {
            try {
                await fetch(`/api/complete-task/${encodeURIComponent(data.taskId)}`, {
                    method: "DELETE"
                });
                await notifyOpenClients({
                    type: "TASKS_UPDATED",
                    taskId: data.taskId
                });
            } catch (err) {
                console.error("[SW] Failed to complete task from notification:", err);
            }
        })());
        return;
    }

    if (action === "snooze" && data.taskId) {
        event.waitUntil((async () => {
            try {
                await fetch(`/api/push/tasks/${encodeURIComponent(data.taskId)}/snooze`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ hours: 24 })
                });
            } catch (err) {
                console.error("[SW] Failed to snooze task from notification:", err);
            }
        })());
        return;
    }

    const targetUrl = data.url || "/?checkin=overdue";

    event.waitUntil((async () => {
        const windowClients = await self.clients.matchAll({
            type: "window",
            includeUncontrolled: true
        });

        for (const client of windowClients) {
            if (client.url && client.url.startsWith(self.location.origin)) {
                if (typeof client.focus === "function") {
                    await client.focus();
                }
                client.postMessage({
                    type: "OPEN_OVERDUE_CHECKIN",
                    taskId: data.taskId || null,
                    taskIds: Array.isArray(data.taskIds) ? data.taskIds : []
                });
                return;
            }
        }

        if (self.clients.openWindow) {
            await self.clients.openWindow(targetUrl);
        }
    })());
});
