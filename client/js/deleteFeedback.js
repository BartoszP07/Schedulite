(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.deleteFeedback = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initDeleteFeedback({ utils }) {
        const {
            isTestEnv,
            DEFAULT_TASK_COLOUR,
            getPriorityClass,
            formatTimeWindow
        } = utils;

        // Delete confirmation warning modal elements
        const confirmBackdrop = document.getElementById("delete-confirm-backdrop");
        const confirmModal = document.getElementById("delete-confirm-modal");
        const confirmTitleEl = document.getElementById("delete-confirm-title");
        const confirmMessageEl = document.getElementById("delete-confirm-message");
        const confirmCloseBtn = document.getElementById("close-delete-confirm-btn");
        const confirmCancelBtn = document.getElementById("delete-confirm-cancel-btn");
        const confirmConfirmBtn = document.getElementById("delete-confirm-confirm-btn");
        const previewCard = document.getElementById("delete-confirm-preview");
        const previewTitleEl = document.getElementById("delete-confirm-event-title");
        const previewMetaEl = document.getElementById("delete-confirm-event-meta");
        const previewPriorityEl = document.getElementById("delete-confirm-event-priority");

        // 5-second undo toast elements
        const undoToast = document.getElementById("undo-toast");
        const undoToastDot = document.getElementById("undo-toast-dot");
        const undoToastText = document.getElementById("undo-toast-text");
        const undoToastCountdown = document.getElementById("undo-toast-countdown");
        const undoToastBtn = document.getElementById("undo-toast-btn");
        const undoToastCloseBtn = document.getElementById("undo-toast-close-btn");
        const undoToastProgress = document.getElementById("undo-toast-progress");

        let pendingConfirmResolve = null;
        let lastTriggerElement = null;
        let modalCloseTimer = null;

        let activeUndoEntry = null;
        let undoCountdownInterval = null;
        let undoExpireTimer = null;
        let toastHideTimer = null;

        function prefersReducedMotion() {
            if (isTestEnv || typeof window === "undefined" || typeof window.matchMedia !== "function") {
                return true;
            }
            return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        }

        function isConfirmModalOpen() {
            return Boolean(
                confirmBackdrop &&
                confirmBackdrop.classList.contains("open") &&
                !confirmBackdrop.classList.contains("closing")
            );
        }

        function isUndoToastVisible() {
            return Boolean(
                undoToast &&
                !undoToast.classList.contains("hidden-btn") &&
                !undoToast.classList.contains("closing")
            );
        }

        function populatePreview(itemData) {
            const title = itemData?.title || "Untitled Task";
            const deadline = itemData?.deadline || "";
            const timeWindow = formatTimeWindow(itemData?.start_time, itemData?.duration);
            const priority = itemData?.priority || "Low";
            const colour = itemData?.colour || DEFAULT_TASK_COLOUR;

            const heading = itemData?.heading || "Delete this event?";
            const warningMessage = itemData?.warningMessage || "This will remove the event from Schedulite and its linked Google Calendar entry. You'll have 5 seconds to undo after deleting.";
            const cancelLabel = itemData?.cancelLabel || "Keep Event";
            const confirmLabel = itemData?.confirmLabel || "Delete Event";

            if (confirmTitleEl) {
                confirmTitleEl.textContent = heading;
            }

            if (confirmMessageEl) {
                confirmMessageEl.textContent = warningMessage;
            }

            if (confirmCancelBtn) {
                confirmCancelBtn.textContent = cancelLabel;
            }

            if (confirmConfirmBtn) {
                confirmConfirmBtn.textContent = confirmLabel;
            }

            if (previewTitleEl) {
                previewTitleEl.textContent = title;
            }

            if (previewMetaEl) {
                if (typeof itemData?.metaText === "string") {
                    previewMetaEl.textContent = itemData.metaText;
                } else {
                    const metaParts = [];
                    if (deadline) {
                        metaParts.push(deadline);
                    }
                    if (timeWindow && timeWindow !== "--:--") {
                        metaParts.push(timeWindow);
                    }
                    previewMetaEl.textContent = metaParts.join(" · ") || "No date or time set";
                }
            }

            if (previewPriorityEl) {
                if (itemData?.badgeLabel) {
                    const badgeClass = itemData.badgeClass || "neutral-badge";
                    previewPriorityEl.className = `priority-text ${badgeClass}`;
                    previewPriorityEl.textContent = itemData.badgeLabel;
                } else {
                    previewPriorityEl.className = `priority-text ${getPriorityClass(priority)}`;
                    previewPriorityEl.textContent = priority;
                }
            }

            if (previewCard) {
                previewCard.style.setProperty("--confirm-event-colour", colour);
            }
        }

        function openDeleteConfirmModal(taskData, triggerElement) {
            if (!confirmBackdrop || !confirmModal) {
                return Promise.resolve(true);
            }

            if (pendingConfirmResolve) {
                const previousResolve = pendingConfirmResolve;
                pendingConfirmResolve = null;
                previousResolve(false);
            }

            if (modalCloseTimer) {
                clearTimeout(modalCloseTimer);
                modalCloseTimer = null;
            }

            lastTriggerElement = triggerElement || document.activeElement || null;
            populatePreview(taskData);

            confirmBackdrop.classList.remove("closing");
            confirmBackdrop.classList.add("open");
            confirmBackdrop.setAttribute("aria-hidden", "false");
            document.documentElement.classList.add("delete-confirm-open");
            document.body.classList.add("delete-confirm-open");

            if (confirmCancelBtn && typeof confirmCancelBtn.focus === "function") {
                confirmCancelBtn.focus();
            }

            return new Promise((resolve) => {
                pendingConfirmResolve = resolve;
            });
        }

        function finishClosingConfirmModal() {
            if (!confirmBackdrop) return;
            confirmBackdrop.classList.remove("open", "closing");
            confirmBackdrop.setAttribute("aria-hidden", "true");
            modalCloseTimer = null;
        }

        function closeDeleteConfirmModal(confirmed = false) {
            const resolve = pendingConfirmResolve;
            pendingConfirmResolve = null;

            document.documentElement.classList.remove("delete-confirm-open");
            document.body.classList.remove("delete-confirm-open");

            if (confirmBackdrop) {
                if (prefersReducedMotion()) {
                    finishClosingConfirmModal();
                } else {
                    confirmBackdrop.classList.remove("open");
                    confirmBackdrop.classList.add("closing");
                    if (modalCloseTimer) {
                        clearTimeout(modalCloseTimer);
                    }
                    modalCloseTimer = setTimeout(finishClosingConfirmModal, 160);
                }
            }

            if (!confirmed && lastTriggerElement && lastTriggerElement.isConnected && typeof lastTriggerElement.focus === "function") {
                lastTriggerElement.focus();
            }
            lastTriggerElement = null;

            if (typeof resolve === "function") {
                resolve(Boolean(confirmed));
            }
        }

        function handleConfirmModalTabTrap(event) {
            if (!confirmModal) return;
            const focusable = Array.from(
                confirmModal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])')
            );
            if (focusable.length === 0) return;

            const firstEl = focusable[0];
            const lastEl = focusable[focusable.length - 1];

            if (event.shiftKey) {
                if (document.activeElement === firstEl || !confirmModal.contains(document.activeElement)) {
                    event.preventDefault();
                    lastEl.focus();
                }
            } else {
                if (document.activeElement === lastEl || !confirmModal.contains(document.activeElement)) {
                    event.preventDefault();
                    firstEl.focus();
                }
            }
        }

        function clearUndoTimers() {
            if (undoCountdownInterval) {
                clearInterval(undoCountdownInterval);
                undoCountdownInterval = null;
            }
            if (undoExpireTimer) {
                clearTimeout(undoExpireTimer);
                undoExpireTimer = null;
            }
        }

        function finishHidingUndoToast() {
            if (!undoToast) return;
            undoToast.classList.add("hidden-btn");
            undoToast.classList.remove("open", "closing");
            if (undoToastProgress) {
                undoToastProgress.classList.remove("is-running");
            }
            toastHideTimer = null;
        }

        function hideUndoToast() {
            if (!undoToast) return;

            if (toastHideTimer) {
                clearTimeout(toastHideTimer);
                toastHideTimer = null;
            }

            if (prefersReducedMotion()) {
                finishHidingUndoToast();
                return;
            }

            undoToast.classList.remove("open");
            undoToast.classList.add("closing");
            toastHideTimer = setTimeout(finishHidingUndoToast, 160);
        }

        function resetUndoProgressBar(durationMs) {
            if (!undoToastProgress) return;
            undoToastProgress.classList.remove("is-running");
            void undoToastProgress.offsetWidth;
            undoToastProgress.style.animationDuration = `${durationMs}ms`;
            undoToastProgress.classList.add("is-running");
        }

        function commitPendingUndo({ useKeepalive = false } = {}) {
            if (!activeUndoEntry) return;

            const entry = activeUndoEntry;
            activeUndoEntry = null;
            clearUndoTimers();
            hideUndoToast();

            if (typeof entry.onCommit === "function") {
                Promise.resolve(entry.onCommit({ useKeepalive })).catch((err) => {
                    console.error("Error committing pending deletion:", err);
                });
            }
        }

        function triggerUndo() {
            if (!activeUndoEntry) return;

            const entry = activeUndoEntry;
            activeUndoEntry = null;
            clearUndoTimers();
            hideUndoToast();

            if (typeof entry.onUndo === "function") {
                entry.onUndo();
            }
        }

        function dismissUndoToast() {
            commitPendingUndo({ useKeepalive: false });
        }

        function showUndoToast({ message, colour, durationMs = 5000, onUndo, onCommit }) {
            if (activeUndoEntry) {
                commitPendingUndo({ useKeepalive: false });
            }

            clearUndoTimers();

            if (toastHideTimer) {
                clearTimeout(toastHideTimer);
                toastHideTimer = null;
            }

            activeUndoEntry = { onUndo, onCommit };

            if (undoToastText) {
                undoToastText.textContent = message || "Event deleted";
            }

            if (undoToastDot) {
                undoToastDot.style.setProperty("--undo-event-colour", colour || DEFAULT_TASK_COLOUR);
            }

            let secondsLeft = Math.max(1, Math.ceil(durationMs / 1000));
            if (undoToastCountdown) {
                undoToastCountdown.textContent = `${secondsLeft}s`;
            }

            if (undoToast) {
                undoToast.classList.remove("hidden-btn", "closing");
                undoToast.classList.add("open");
            }

            resetUndoProgressBar(durationMs);

            undoCountdownInterval = setInterval(() => {
                secondsLeft = Math.max(1, secondsLeft - 1);
                if (undoToastCountdown) {
                    undoToastCountdown.textContent = `${secondsLeft}s`;
                }
            }, 1000);

            undoExpireTimer = setTimeout(() => {
                commitPendingUndo({ useKeepalive: false });
            }, durationMs);
        }

        if (confirmConfirmBtn) {
            confirmConfirmBtn.addEventListener("click", () => {
                closeDeleteConfirmModal(true);
            });
        }

        if (confirmCancelBtn) {
            confirmCancelBtn.addEventListener("click", () => {
                closeDeleteConfirmModal(false);
            });
        }

        if (confirmCloseBtn) {
            confirmCloseBtn.addEventListener("click", () => {
                closeDeleteConfirmModal(false);
            });
        }

        if (confirmBackdrop) {
            confirmBackdrop.addEventListener("click", (event) => {
                if (event.target === confirmBackdrop) {
                    closeDeleteConfirmModal(false);
                }
            });
        }

        if (undoToastBtn) {
            undoToastBtn.addEventListener("click", triggerUndo);
        }

        if (undoToastCloseBtn) {
            undoToastCloseBtn.addEventListener("click", dismissUndoToast);
        }

        document.addEventListener("keydown", (event) => {
            if (!isConfirmModalOpen()) return;

            if (event.key === "Escape") {
                event.preventDefault();
                closeDeleteConfirmModal(false);
            } else if (event.key === "Tab") {
                handleConfirmModalTabTrap(event);
            }
        });

        if (typeof window !== "undefined") {
            window.addEventListener("pagehide", () => {
                commitPendingUndo({ useKeepalive: true });
            });
        }

        return {
            openDeleteConfirmModal,
            closeDeleteConfirmModal,
            isConfirmModalOpen,
            showUndoToast,
            triggerUndo,
            dismissUndoToast,
            commitPendingUndo,
            isUndoToastVisible
        };
    }

    return { initDeleteFeedback };
});
