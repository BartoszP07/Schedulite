(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.pushNotifications = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    const BANNER_DISMISSED_KEY = "schedulite_push_banner_dismissed";

    function isMobileDevice(userAgentOverride, maxTouchPointsOverride) {
        const nav = typeof navigator !== "undefined" ? navigator : {};
        const ua = typeof userAgentOverride === "string"
            ? userAgentOverride
            : (nav.userAgent || "");
        const touchPoints = typeof maxTouchPointsOverride === "number"
            ? maxTouchPointsOverride
            : (Number(nav.maxTouchPoints) || 0);

        if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
            return true;
        }
        if (/Macintosh/i.test(ua) && touchPoints > 1) {
            return true;
        }
        return false;
    }

    function isStandalonePwa() {
        const hasMatchMedia = typeof window !== "undefined" && typeof window.matchMedia === "function";
        const displayStandalone = hasMatchMedia
            ? Boolean(window.matchMedia("(display-mode: standalone)").matches)
            : false;
        const iosStandalone = typeof navigator !== "undefined" && navigator.standalone === true;
        return displayStandalone || iosStandalone;
    }

    function detectDeviceLabel(userAgentOverride) {
        const nav = typeof navigator !== "undefined" ? navigator : {};
        const ua = typeof userAgentOverride === "string" ? userAgentOverride : (nav.userAgent || "");
        if (/iPhone/i.test(ua)) return "iPhone Home Screen";
        if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && (Number(nav.maxTouchPoints) || 0) > 1)) {
            return "iPad Home Screen";
        }
        if (/Android/i.test(ua)) return "Android Home Screen";
        return "Mobile Home Screen";
    }

    function urlBase64ToUint8Array(base64String) {
        const clean = String(base64String || "").trim();
        const padding = "=".repeat((4 - (clean.length % 4)) % 4);
        const base64 = (clean + padding).replace(/-/g, "+").replace(/_/g, "/");
        const rawData = typeof window !== "undefined" && typeof window.atob === "function"
            ? window.atob(base64)
            : Buffer.from(base64, "base64").toString("binary");

        const outputArray = new Uint8Array(rawData.length);
        for (let i = 0; i < rawData.length; i += 1) {
            outputArray[i] = rawData.charCodeAt(i);
        }
        return outputArray;
    }

    function initPushNotifications({
        utils,
        onTasksMutated,
        onRescheduleTask,
        onOpenSchedulerTab
    } = {}) {
        const {
            isTestEnv,
            DEFAULT_TASK_COLOUR,
            getPriorityClass,
            formatTimeWindow
        } = utils;

        const menuSection = document.getElementById("mobile-push-menu-section");
        const installHint = document.getElementById("mobile-push-install-hint");
        const toggleBtn = document.getElementById("mobile-push-toggle-btn");
        const statusText = document.getElementById("mobile-push-status-text");
        const extraActions = document.getElementById("mobile-push-extra-actions");
        const testBtn = document.getElementById("mobile-push-test-btn");
        const reviewOverdueBtn = document.getElementById("mobile-review-overdue-btn");

        const bannerEl = document.getElementById("mobile-push-banner");
        const bannerEnableBtn = document.getElementById("mobile-push-banner-enable-btn");
        const bannerDismissBtn = document.getElementById("mobile-push-banner-dismiss-btn");

        const checkinBackdrop = document.getElementById("overdue-checkin-backdrop");
        const checkinSubtitle = document.getElementById("overdue-checkin-subtitle");
        const checkinList = document.getElementById("overdue-checkin-list");
        const checkinEmpty = document.getElementById("overdue-checkin-empty");
        const closeCheckinBtn = document.getElementById("close-overdue-checkin-btn");
        const closeCheckinFooterBtn = document.getElementById("overdue-checkin-close-footer-btn");

        let swRegistration = null;
        let currentSubscription = null;
        let isBusy = false;

        function isBrowserPushSupported() {
            return (
                typeof window !== "undefined" &&
                typeof navigator !== "undefined" &&
                "serviceWorker" in navigator &&
                "PushManager" in window &&
                "Notification" in window
            );
        }

        function isBannerDismissed() {
            try {
                return window.localStorage.getItem(BANNER_DISMISSED_KEY) === "1";
            } catch (_) {
                return false;
            }
        }

        function setBannerDismissed() {
            try {
                window.localStorage.setItem(BANNER_DISMISSED_KEY, "1");
            } catch (_) {
                // Ignore storage quota or private browsing errors
            }
        }

        function setStatusMessage(message) {
            if (!statusText) return;
            if (!message) {
                statusText.textContent = "";
                statusText.classList.add("hidden-btn");
                return;
            }
            statusText.textContent = message;
            statusText.classList.remove("hidden-btn");
        }

        async function syncAppBadge(overdueCount) {
            if (!isMobileDevice() || !isStandalonePwa()) {
                return;
            }
            if (typeof navigator === "undefined" || typeof navigator.setAppBadge !== "function") {
                return;
            }
            const count = Math.max(0, Number(overdueCount) || 0);
            try {
                if (count > 0) {
                    await navigator.setAppBadge(count);
                } else if (typeof navigator.clearAppBadge === "function") {
                    await navigator.clearAppBadge();
                }
            } catch (_) {
                // Ignore unsupported badge calls
            }
        }

        function updateSubscriptionUi(subscribed, statusNote = "") {
            if (toggleBtn) {
                toggleBtn.classList.remove("hidden-btn");
                toggleBtn.classList.toggle("is-subscribed", Boolean(subscribed));
                toggleBtn.textContent = subscribed ? "✓ Overdue Alerts On" : "Enable Overdue Alerts";
                toggleBtn.setAttribute("aria-pressed", String(Boolean(subscribed)));
            }

            if (extraActions) {
                extraActions.classList.toggle("hidden-btn", !subscribed);
            }

            if (bannerEl) {
                const permission = typeof Notification !== "undefined" ? Notification.permission : "default";
                const showBanner = !subscribed && permission === "default" && !isBannerDismissed();
                bannerEl.classList.toggle("hidden-btn", !showBanner);
            }

            if (statusNote) {
                setStatusMessage(statusNote);
            } else if (subscribed) {
                setStatusMessage("Active on this Home Screen app.");
            } else {
                setStatusMessage("");
            }
        }

        async function refreshSubscriptionState() {
            if (!isBrowserPushSupported()) {
                return;
            }

            try {
                if (!swRegistration) {
                    swRegistration = await navigator.serviceWorker.register("/sw.js");
                }
                currentSubscription = await swRegistration.pushManager.getSubscription();
                const endpoint = currentSubscription ? currentSubscription.endpoint : "";

                if (endpoint) {
                    const res = await fetch(`/api/push/status?endpoint=${encodeURIComponent(endpoint)}`);
                    if (res.ok) {
                        const statusData = await res.json();
                        if (statusData.subscribed) {
                            updateSubscriptionUi(true);
                            await syncAppBadge(statusData.overdueCount);
                            return;
                        }
                    }
                    // Browser holds a subscription that the server no longer has -> re-sync silently
                    const rawSub = typeof currentSubscription.toJSON === "function"
                        ? currentSubscription.toJSON()
                        : currentSubscription;
                    await fetch("/api/push/subscribe", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            subscription: rawSub,
                            isMobilePwa: true,
                            deviceLabel: detectDeviceLabel()
                        })
                    });
                    updateSubscriptionUi(true);
                    return;
                }

                updateSubscriptionUi(false);
            } catch (err) {
                console.error("Failed to check push subscription:", err);
                updateSubscriptionUi(false);
            }
        }

        async function enableMobilePushNotifications() {
            if (isBusy || !isBrowserPushSupported()) {
                return;
            }

            isBusy = true;
            if (toggleBtn) toggleBtn.disabled = true;
            if (bannerEnableBtn) bannerEnableBtn.disabled = true;

            try {
                // Request notification permission directly inside the tap gesture (required for iOS PWA)
                const permission = await Notification.requestPermission();
                if (permission !== "granted") {
                    const deniedMsg = permission === "denied"
                        ? "Notifications are blocked. Enable them in device Settings."
                        : "Notification permission was not granted.";
                    updateSubscriptionUi(false, deniedMsg);
                    return;
                }

                if (!swRegistration) {
                    swRegistration = await navigator.serviceWorker.register("/sw.js");
                }
                const readyReg = await navigator.serviceWorker.ready;
                const activeReg = readyReg || swRegistration;

                const keyRes = await fetch("/api/push/public-key");
                const keyData = await keyRes.json();
                if (!keyRes.ok || !keyData.publicKey) {
                    throw new Error(keyData.error || "Missing VAPID public key.");
                }

                let sub = await activeReg.pushManager.getSubscription();
                if (!sub) {
                    sub = await activeReg.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
                    });
                }

                const rawSub = typeof sub.toJSON === "function" ? sub.toJSON() : sub;
                const saveRes = await fetch("/api/push/subscribe", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        subscription: rawSub,
                        isMobilePwa: true,
                        deviceLabel: detectDeviceLabel()
                    })
                });
                const saveData = await saveRes.json();
                if (!saveRes.ok || !saveData.success) {
                    throw new Error(saveData.error || "Failed to save mobile push subscription.");
                }

                currentSubscription = sub;
                updateSubscriptionUi(true, "Overdue alerts enabled.");
            } catch (err) {
                console.error("Error enabling mobile push notifications:", err);
                setStatusMessage(err.message || "Could not enable alerts.");
            } finally {
                isBusy = false;
                if (toggleBtn) toggleBtn.disabled = false;
                if (bannerEnableBtn) bannerEnableBtn.disabled = false;
            }
        }

        async function disableMobilePushNotifications() {
            if (isBusy || !isBrowserPushSupported()) {
                return;
            }

            isBusy = true;
            if (toggleBtn) toggleBtn.disabled = true;

            try {
                const sub = currentSubscription || (swRegistration ? await swRegistration.pushManager.getSubscription() : null);
                const endpoint = sub ? sub.endpoint : "";

                if (sub) {
                    await sub.unsubscribe();
                }

                if (endpoint) {
                    await fetch("/api/push/unsubscribe", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ endpoint })
                    });
                }

                currentSubscription = null;
                updateSubscriptionUi(false, "Overdue alerts turned off.");
            } catch (err) {
                console.error("Error disabling mobile push notifications:", err);
                setStatusMessage("Could not turn off alerts.");
            } finally {
                isBusy = false;
                if (toggleBtn) toggleBtn.disabled = false;
            }
        }

        async function sendTestNotification() {
            if (!currentSubscription) {
                return;
            }

            if (testBtn) testBtn.disabled = true;
            setStatusMessage("Sending test notification...");

            try {
                const res = await fetch("/api/push/test", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ endpoint: currentSubscription.endpoint })
                });
                const data = await res.json();
                if (!res.ok || !data.success) {
                    throw new Error(data.error || "Failed to send test alert.");
                }
                setStatusMessage("Test notification sent!");
            } catch (err) {
                setStatusMessage(err.message || "Test notification failed.");
            } finally {
                if (testBtn) testBtn.disabled = false;
            }
        }

        function isCheckinModalOpen() {
            return Boolean(checkinBackdrop && checkinBackdrop.classList.contains("open"));
        }

        function closeOverdueCheckinModal() {
            if (!checkinBackdrop) return;
            checkinBackdrop.classList.remove("open");
            checkinBackdrop.setAttribute("aria-hidden", "true");
            document.documentElement.classList.remove("checkin-modal-open");
            document.body.classList.remove("checkin-modal-open");
        }

        function updateCheckinEmptyState() {
            if (!checkinList || !checkinEmpty) return;
            const remainingCards = checkinList.querySelectorAll(".checkin-task-card").length;
            checkinEmpty.classList.toggle("hidden-btn", remainingCards > 0);
            if (checkinSubtitle) {
                checkinSubtitle.textContent = remainingCards > 0
                    ? `${remainingCards} ${remainingCards === 1 ? "task has" : "tasks have"} passed their deadline.`
                    : "All overdue tasks are cleaned up.";
            }
            syncAppBadge(remainingCards);
        }

        function createCheckinTaskCard(task, isFocused) {
            const card = document.createElement("article");
            card.className = isFocused ? "checkin-task-card is-focused-checkin" : "checkin-task-card";
            card.dataset.taskId = String(task.id);
            card.style.setProperty("--checkin-task-colour", task.colour || DEFAULT_TASK_COLOUR);

            const topRow = document.createElement("div");
            topRow.className = "checkin-task-top";

            const infoCol = document.createElement("div");
            infoCol.className = "checkin-task-info";

            const titleEl = document.createElement("h3");
            titleEl.className = "checkin-task-title";
            titleEl.textContent = task.title || "Untitled Task";
            infoCol.appendChild(titleEl);

            const timeWindow = formatTimeWindow(task.start_time, task.duration);
            const durText = task.duration ? `${task.duration}h` : "";
            const metaParts = [task.deadline || "No date", timeWindow];
            if (durText) metaParts.push(durText);

            const metaEl = document.createElement("p");
            metaEl.className = "checkin-task-meta";
            metaEl.textContent = metaParts.join(" · ");
            infoCol.appendChild(metaEl);

            if (task.description) {
                const descEl = document.createElement("p");
                descEl.className = "checkin-task-desc";
                descEl.textContent = task.description;
                infoCol.appendChild(descEl);
            }

            const priorityBadge = document.createElement("span");
            const priorityVal = task.priority || "Low";
            priorityBadge.className = `checkin-task-priority ${getPriorityClass(priorityVal)}`;
            priorityBadge.textContent = priorityVal;

            topRow.appendChild(infoCol);
            topRow.appendChild(priorityBadge);
            card.appendChild(topRow);

            const actionsRow = document.createElement("div");
            actionsRow.className = "checkin-task-actions";

            const completeBtn = document.createElement("button");
            completeBtn.type = "button";
            completeBtn.className = "checkin-complete-btn";
            completeBtn.textContent = "Completed";
            completeBtn.addEventListener("click", async () => {
                completeBtn.disabled = true;
                try {
                    const res = await fetch(`/api/complete-task/${encodeURIComponent(task.id)}`, {
                        method: "DELETE"
                    });
                    if (!res.ok) {
                        throw new Error("Failed to complete task");
                    }
                    card.remove();
                    updateCheckinEmptyState();
                    if (typeof onTasksMutated === "function") {
                        await onTasksMutated();
                    }
                } catch (err) {
                    console.error("Failed to complete overdue task:", err);
                    completeBtn.disabled = false;
                }
            });

            const snoozeBtn = document.createElement("button");
            snoozeBtn.type = "button";
            snoozeBtn.className = "checkin-snooze-btn";
            snoozeBtn.textContent = "Not yet (24h)";
            snoozeBtn.addEventListener("click", async () => {
                snoozeBtn.disabled = true;
                try {
                    const res = await fetch(`/api/push/tasks/${encodeURIComponent(task.id)}/snooze`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ hours: 24 })
                    });
                    if (!res.ok) {
                        throw new Error("Failed to snooze task");
                    }
                    card.remove();
                    updateCheckinEmptyState();
                } catch (err) {
                    console.error("Failed to snooze overdue task:", err);
                    snoozeBtn.disabled = false;
                }
            });

            const rescheduleBtn = document.createElement("button");
            rescheduleBtn.type = "button";
            rescheduleBtn.className = "checkin-reschedule-btn";
            rescheduleBtn.textContent = "Reschedule";
            rescheduleBtn.addEventListener("click", () => {
                closeOverdueCheckinModal();
                if (typeof onOpenSchedulerTab === "function") {
                    onOpenSchedulerTab();
                }
                if (typeof onRescheduleTask === "function") {
                    onRescheduleTask(task.id);
                }
            });

            const deleteBtn = document.createElement("button");
            deleteBtn.type = "button";
            deleteBtn.className = "checkin-delete-btn";
            deleteBtn.textContent = "Delete";
            deleteBtn.addEventListener("click", async () => {
                deleteBtn.disabled = true;
                try {
                    const res = await fetch(`/api/delete-task/${encodeURIComponent(task.id)}`, {
                        method: "DELETE"
                    });
                    if (!res.ok) {
                        throw new Error("Failed to delete task");
                    }
                    card.remove();
                    updateCheckinEmptyState();
                    if (typeof onTasksMutated === "function") {
                        await onTasksMutated();
                    }
                } catch (err) {
                    console.error("Failed to delete overdue task:", err);
                    deleteBtn.disabled = false;
                }
            });

            actionsRow.appendChild(completeBtn);
            actionsRow.appendChild(snoozeBtn);
            actionsRow.appendChild(rescheduleBtn);
            actionsRow.appendChild(deleteBtn);
            card.appendChild(actionsRow);

            return card;
        }

        async function openOverdueCheckinModal(focusTaskId = null) {
            if (!checkinBackdrop || !checkinList) return;

            checkinBackdrop.classList.add("open");
            checkinBackdrop.setAttribute("aria-hidden", "false");
            document.documentElement.classList.add("checkin-modal-open");
            document.body.classList.add("checkin-modal-open");

            checkinList.innerHTML = "";
            if (checkinEmpty) {
                checkinEmpty.classList.add("hidden-btn");
            }
            if (checkinSubtitle) {
                checkinSubtitle.textContent = "Loading overdue tasks...";
            }

            try {
                const res = await fetch("/api/push/overdue-tasks");
                const data = await res.json();
                const rawTasks = Array.isArray(data?.tasks) ? data.tasks : [];

                const numericFocusId = focusTaskId !== null && focusTaskId !== undefined && focusTaskId !== ""
                    ? Number(focusTaskId)
                    : null;

                const orderedTasks = [...rawTasks];
                if (numericFocusId && !Number.isNaN(numericFocusId)) {
                    orderedTasks.sort((a, b) => {
                        const aFocus = Number(a.id) === numericFocusId ? 0 : 1;
                        const bFocus = Number(b.id) === numericFocusId ? 0 : 1;
                        return aFocus - bFocus;
                    });
                }

                for (const task of orderedTasks) {
                    const isFocused = Boolean(numericFocusId && Number(task.id) === numericFocusId);
                    checkinList.appendChild(createCheckinTaskCard(task, isFocused));
                }

                updateCheckinEmptyState();
            } catch (err) {
                console.error("Failed to load overdue tasks:", err);
                if (checkinSubtitle) {
                    checkinSubtitle.textContent = "Could not load overdue tasks. Try again.";
                }
            }
        }

        function applyEnvironmentVisibility() {
            const mobile = isMobileDevice();
            const standalone = isStandalonePwa();

            if (!mobile) {
                if (menuSection) menuSection.classList.add("hidden-btn");
                if (bannerEl) bannerEl.classList.add("hidden-btn");
                return;
            }

            if (menuSection) {
                menuSection.classList.remove("hidden-btn");
            }

            if (!standalone) {
                if (installHint) installHint.classList.remove("hidden-btn");
                if (toggleBtn) toggleBtn.classList.add("hidden-btn");
                if (extraActions) extraActions.classList.add("hidden-btn");
                if (bannerEl) bannerEl.classList.add("hidden-btn");
                setStatusMessage("");
                return;
            }

            if (installHint) {
                installHint.classList.add("hidden-btn");
            }

            if (!isBrowserPushSupported()) {
                if (toggleBtn) toggleBtn.classList.add("hidden-btn");
                if (extraActions) extraActions.classList.add("hidden-btn");
                if (bannerEl) bannerEl.classList.add("hidden-btn");
                setStatusMessage("Notifications require iOS 16.4+ Home Screen app or Android Chrome.");
                return;
            }

            if (!isTestEnv) {
                refreshSubscriptionState();
            } else {
                updateSubscriptionUi(false);
            }
        }

        if (toggleBtn) {
            toggleBtn.addEventListener("click", () => {
                if (currentSubscription) {
                    disableMobilePushNotifications();
                } else {
                    enableMobilePushNotifications();
                }
            });
        }

        if (bannerEnableBtn) {
            bannerEnableBtn.addEventListener("click", () => {
                enableMobilePushNotifications();
            });
        }

        if (bannerDismissBtn) {
            bannerDismissBtn.addEventListener("click", () => {
                setBannerDismissed();
                if (bannerEl) {
                    bannerEl.classList.add("hidden-btn");
                }
            });
        }

        if (testBtn) {
            testBtn.addEventListener("click", sendTestNotification);
        }

        if (reviewOverdueBtn) {
            reviewOverdueBtn.addEventListener("click", () => {
                openOverdueCheckinModal();
            });
        }

        if (closeCheckinBtn) {
            closeCheckinBtn.addEventListener("click", closeOverdueCheckinModal);
        }

        if (closeCheckinFooterBtn) {
            closeCheckinFooterBtn.addEventListener("click", closeOverdueCheckinModal);
        }

        if (checkinBackdrop) {
            checkinBackdrop.addEventListener("click", (event) => {
                if (event.target === checkinBackdrop) {
                    closeOverdueCheckinModal();
                }
            });
        }

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && isCheckinModalOpen()) {
                closeOverdueCheckinModal();
            }
        });

        if (typeof navigator !== "undefined" && "serviceWorker" in navigator && navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === "function") {
            navigator.serviceWorker.addEventListener("message", async (event) => {
                const msg = event.data;
                if (!msg || typeof msg !== "object") {
                    return;
                }
                if (msg.type === "OPEN_OVERDUE_CHECKIN") {
                    await openOverdueCheckinModal(msg.taskId || null);
                } else if (msg.type === "TASKS_UPDATED" && typeof onTasksMutated === "function") {
                    await onTasksMutated();
                }
            });
        }

        applyEnvironmentVisibility();

        if (!isTestEnv && typeof window !== "undefined") {
            const params = new URLSearchParams(window.location.search);
            const checkinParam = params.get("checkin");
            if (checkinParam) {
                params.delete("checkin");
                const cleanedQuery = params.toString();
                const nextUrl = cleanedQuery
                    ? `${window.location.pathname}?${cleanedQuery}`
                    : window.location.pathname;
                window.history.replaceState({}, document.title, nextUrl);

                const parsedId = /^\d+$/.test(checkinParam) ? Number(checkinParam) : null;
                openOverdueCheckinModal(parsedId);
            }
        }

        return {
            isMobileDevice,
            isStandalonePwa,
            urlBase64ToUint8Array,
            applyEnvironmentVisibility,
            openOverdueCheckinModal,
            closeOverdueCheckinModal,
            isCheckinModalOpen,
            syncAppBadge
        };
    }

    return {
        initPushNotifications,
        isMobileDevice,
        isStandalonePwa,
        urlBase64ToUint8Array,
        detectDeviceLabel
    };
});
