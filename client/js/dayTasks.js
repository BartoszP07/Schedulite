(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.dayTasks = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initDayTasks({ utils, onLeaveSchedulerTab, deleteFeedback }) {
        const { isTestEnv, DEFAULT_TASK_COLOUR, buildColourSwatches } = utils;

        // Tab Navigation
        const appTabsNav = document.getElementById("app-tabs");
        const schedulerTabView = document.getElementById("scheduler-tab-view");
        const dayTasksTabView = document.getElementById("day-tasks-tab-view");
        const weekPlannerTabView = document.getElementById("week-planner-tab-view");

        function switchAppTab(tabName) {
            const allowedTabs = ["scheduler", "day-tasks", "week-planner"];
            const normalized = allowedTabs.includes(tabName) ? tabName : "scheduler";

            if (appTabsNav) {
                appTabsNav.querySelectorAll(".app-tab-btn").forEach((btn) => {
                    btn.classList.toggle("active-tab", btn.dataset.tab === normalized);
                });
            }

            if (schedulerTabView) {
                schedulerTabView.classList.toggle("active-view", normalized === "scheduler");
                schedulerTabView.classList.toggle("hidden-view", normalized !== "scheduler");
            }

            if (dayTasksTabView) {
                dayTasksTabView.classList.toggle("active-view", normalized === "day-tasks");
                dayTasksTabView.classList.toggle("hidden-view", normalized !== "day-tasks");
            }

            if (weekPlannerTabView) {
                weekPlannerTabView.classList.toggle("active-view", normalized === "week-planner");
                weekPlannerTabView.classList.toggle("hidden-view", normalized !== "week-planner");
            }

            if (normalized !== "scheduler" && typeof onLeaveSchedulerTab === "function") {
                onLeaveSchedulerTab();
            }
        }

        if (appTabsNav) {
            appTabsNav.addEventListener("click", (event) => {
                const btn = event.target.closest(".app-tab-btn");
                if (!btn) return;
                switchAppTab(btn.dataset.tab);
            });
        }

        // Quick Tasks Elements & State
        const dayTasksSummaryBadge = document.getElementById("day-tasks-summary-badge");
        const addDayTaskForm = document.getElementById("add-day-task-form");
        const dayTaskTitleInput = document.getElementById("day-task-title-inp");
        const dayTaskDescInput = document.getElementById("day-task-desc-inp");
        const emptyDayTasksMessage = document.getElementById("empty-day-tasks-message");
        const dayTaskListEl = document.getElementById("day-task-list");
        const clearCompletedDayTasksBtn = document.getElementById("clear-completed-day-tasks-btn");

        let dayTasksState = [];
        const pendingDeletedDayTaskIds = new Set();

        function sortDayTasksList(items) {
            return [...items].sort((a, b) => {
                const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
                if (pinDiff !== 0) return pinDiff;

                const doneDiff = Number(Boolean(a.completed)) - Number(Boolean(b.completed));
                if (doneDiff !== 0) return doneDiff;

                return (Number(b.id) || 0) - (Number(a.id) || 0);
            });
        }

        function updateDayTasksSummary() {
            const total = dayTasksState.length;
            const done = dayTasksState.filter((t) => t.completed).length;
            const remaining = total - done;

            if (dayTasksSummaryBadge) {
                dayTasksSummaryBadge.textContent = done > 0
                    ? `${remaining} to do · ${done} done`
                    : `${remaining} to do`;
            }

            if (emptyDayTasksMessage) {
                emptyDayTasksMessage.style.display = total > 0 ? "none" : "block";
            }

            if (clearCompletedDayTasksBtn) {
                clearCompletedDayTasksBtn.classList.toggle("hidden-btn", done === 0);
            }
        }

        async function loadDayTasksFromServer() {
            try {
                const res = await fetch("/api/day-tasks");
                if (!res.ok) throw new Error("Failed to fetch day tasks");
                const items = await res.json();
                dayTasksState = Array.isArray(items)
                    ? items.filter((item) => !pendingDeletedDayTaskIds.has(String(item.id)))
                    : [];
                renderDayTasks();
            } catch (err) {
                console.error("Error loading day tasks:", err);
            }
        }

        async function createDayTask(title, description, colour = "") {
            const res = await fetch("/api/day-tasks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title, description, colour })
            });
            if (!res.ok) throw new Error("Failed to create day task");
            await loadDayTasksFromServer();
        }

        async function toggleDayTask(id) {
            try {
                const res = await fetch(`/api/day-tasks/${encodeURIComponent(id)}/toggle`, { method: "PATCH" });
                if (!res.ok) throw new Error("Failed to toggle day task");
                await loadDayTasksFromServer();
            } catch (err) {
                console.error("Error toggling day task:", err);
            }
        }

        async function togglePinDayTask(id) {
            try {
                const res = await fetch(`/api/day-tasks/${encodeURIComponent(id)}/pin`, { method: "PATCH" });
                if (!res.ok) throw new Error("Failed to pin/unpin day task");
                await loadDayTasksFromServer();
            } catch (err) {
                console.error("Error pinning day task:", err);
            }
        }

        async function updateDayTask(id, title, description, colour) {
            try {
                const res = await fetch(`/api/day-tasks/${encodeURIComponent(id)}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ title, description, colour })
                });
                if (!res.ok) throw new Error("Failed to update day task");
                const saved = await res.json().catch(() => null);
                if (saved && colour !== undefined && saved.colour === undefined) {
                    console.warn("Server didn't return a colour — restart the server to pick up the day task colour changes.");
                }
                dayTasksState = dayTasksState.map((t) =>
                    String(t.id) === String(id) ? { ...t, title, description, colour: colour ?? t.colour, ...(saved || {}) } : t
                );
                renderDayTasks();
                await loadDayTasksFromServer();
            } catch (err) {
                console.error("Error updating day task:", err);
            }
        }

        function highlightRestoredDayTasks(ids) {
            if (isTestEnv || !dayTaskListEl || !Array.isArray(ids) || ids.length === 0) {
                return;
            }
            ids.forEach((taskId) => {
                const itemEl = dayTaskListEl.querySelector(`.day-task-item[data-day-task-id="${CSS.escape ? CSS.escape(String(taskId)) : String(taskId)}"]`);
                if (!itemEl) return;
                itemEl.classList.remove("task-restored-highlight");
                void itemEl.offsetWidth;
                itemEl.classList.add("task-restored-highlight");
                setTimeout(() => {
                    itemEl.classList.remove("task-restored-highlight");
                }, 650);
            });
        }

        async function deleteDayTaskFromServer(id, options = {}) {
            const fetchOptions = {
                method: "DELETE"
            };
            if (options.keepalive) {
                fetchOptions.keepalive = true;
            }

            const res = await fetch(`/api/day-tasks/${encodeURIComponent(id)}`, fetchOptions);
            if (!res.ok) {
                throw new Error("Failed to delete day task");
            }
        }

        async function deleteDayTask(id, triggerButton = null) {
            if (deleteFeedback && deleteFeedback.isConfirmModalOpen()) {
                return;
            }

            const task = dayTasksState.find((t) => String(t.id) === String(id));
            if (!task) {
                if (!deleteFeedback) {
                    try {
                        await deleteDayTaskFromServer(id);
                        await loadDayTasksFromServer();
                    } catch (err) {
                        console.error("Error deleting day task:", err);
                    }
                }
                return;
            }

            const taskSnapshot = { ...task };
            const taskIdKey = String(taskSnapshot.id);

            if (!deleteFeedback) {
                try {
                    await deleteDayTaskFromServer(id);
                    await loadDayTasksFromServer();
                } catch (err) {
                    console.error("Error deleting day task:", err);
                }
                return;
            }

            const confirmed = await deleteFeedback.openDeleteConfirmModal({
                title: taskSnapshot.title,
                colour: taskSnapshot.colour || DEFAULT_TASK_COLOUR,
                heading: "Delete this task?",
                warningMessage: "This will remove the task from your Tasks checklist. You'll have 5 seconds to undo after deleting.",
                cancelLabel: "Keep Task",
                confirmLabel: "Delete Task",
                metaText: taskSnapshot.description || (taskSnapshot.completed ? "Completed task" : "Checklist task"),
                badgeLabel: taskSnapshot.pinned ? "Pinned" : (taskSnapshot.completed ? "Done" : "To do"),
                badgeClass: taskSnapshot.pinned ? "pinned-badge" : (taskSnapshot.completed ? "low-priority" : "neutral-badge")
            }, triggerButton);

            if (!confirmed) {
                return;
            }

            pendingDeletedDayTaskIds.add(taskIdKey);
            dayTasksState = dayTasksState.filter((t) => String(t.id) !== taskIdKey);
            renderDayTasks();

            deleteFeedback.showUndoToast({
                message: `Deleted "${taskSnapshot.title}"`,
                colour: taskSnapshot.colour || DEFAULT_TASK_COLOUR,
                durationMs: 5000,
                onUndo: () => {
                    pendingDeletedDayTaskIds.delete(taskIdKey);
                    const alreadyPresent = dayTasksState.some((t) => String(t.id) === taskIdKey);
                    if (!alreadyPresent) {
                        dayTasksState = [...dayTasksState, taskSnapshot];
                    }
                    renderDayTasks();
                    highlightRestoredDayTasks([taskSnapshot.id]);
                },
                onCommit: async ({ useKeepalive = false } = {}) => {
                    pendingDeletedDayTaskIds.delete(taskIdKey);
                    try {
                        await deleteDayTaskFromServer(taskSnapshot.id, { keepalive: Boolean(useKeepalive) });
                    } catch (err) {
                        console.error("Error deleting day task:", err);
                        if (!useKeepalive) {
                            const alreadyPresent = dayTasksState.some((t) => String(t.id) === taskIdKey);
                            if (!alreadyPresent) {
                                dayTasksState = [...dayTasksState, taskSnapshot];
                            }
                            renderDayTasks();
                        }
                    }
                }
            });
        }

        async function clearCompletedDayTasks(triggerButton = null) {
            const completedTasks = dayTasksState
                .filter((t) => Boolean(t.completed))
                .map((t) => ({ ...t }));

            if (completedTasks.length === 0) {
                return;
            }

            if (!deleteFeedback) {
                try {
                    const res = await fetch("/api/day-tasks/completed", { method: "DELETE" });
                    if (!res.ok) throw new Error("Failed to clear completed day tasks");
                    await loadDayTasksFromServer();
                } catch (err) {
                    console.error("Error clearing completed day tasks:", err);
                }
                return;
            }

            if (deleteFeedback.isConfirmModalOpen()) {
                return;
            }

            const count = completedTasks.length;
            const previewTitles = completedTasks.map((t) => t.title).slice(0, 3).join(", ");
            const overflowSuffix = count > 3 ? ` +${count - 3} more` : "";
            const firstColour = completedTasks[0].colour || DEFAULT_TASK_COLOUR;

            const confirmed = await deleteFeedback.openDeleteConfirmModal({
                title: count === 1 ? completedTasks[0].title : `${count} completed tasks`,
                colour: firstColour,
                heading: count === 1 ? "Clear 1 ticked task?" : `Clear ${count} ticked tasks?`,
                warningMessage: "This will clear the ticked tasks from your checklist. You'll have 5 seconds to undo after clearing.",
                cancelLabel: "Keep Tasks",
                confirmLabel: "Clear Tasks",
                metaText: `${previewTitles}${overflowSuffix}`,
                badgeLabel: "Done",
                badgeClass: "low-priority"
            }, triggerButton);

            if (!confirmed) {
                return;
            }

            const clearedIds = new Set(completedTasks.map((t) => String(t.id)));
            clearedIds.forEach((taskIdKey) => pendingDeletedDayTaskIds.add(taskIdKey));
            dayTasksState = dayTasksState.filter((t) => !clearedIds.has(String(t.id)));
            renderDayTasks();

            deleteFeedback.showUndoToast({
                message: count === 1 ? `Cleared "${completedTasks[0].title}"` : `Cleared ${count} ticked tasks`,
                colour: firstColour,
                durationMs: 5000,
                onUndo: () => {
                    clearedIds.forEach((taskIdKey) => pendingDeletedDayTaskIds.delete(taskIdKey));
                    const existingIds = new Set(dayTasksState.map((t) => String(t.id)));
                    const restored = completedTasks.filter((t) => !existingIds.has(String(t.id)));
                    dayTasksState = [...dayTasksState, ...restored];
                    renderDayTasks();
                    highlightRestoredDayTasks(restored.map((t) => t.id));
                },
                onCommit: async ({ useKeepalive = false } = {}) => {
                    clearedIds.forEach((taskIdKey) => pendingDeletedDayTaskIds.delete(taskIdKey));
                    const failedSnapshots = [];

                    for (const snapshot of completedTasks) {
                        try {
                            await deleteDayTaskFromServer(snapshot.id, { keepalive: Boolean(useKeepalive) });
                        } catch (err) {
                            console.error("Error clearing completed day task:", err);
                            failedSnapshots.push(snapshot);
                        }
                    }

                    if (failedSnapshots.length > 0 && !useKeepalive) {
                        const existingIds = new Set(dayTasksState.map((t) => String(t.id)));
                        const toRestore = failedSnapshots.filter((t) => !existingIds.has(String(t.id)));
                        dayTasksState = [...dayTasksState, ...toRestore];
                        renderDayTasks();
                    }
                }
            });
        }

        function enterDayTaskEditMode(li, task) {
            const leftDiv = li.querySelector(".day-task-left");
            const actionsDiv = li.querySelector(".day-task-actions");
            if (!leftDiv || !actionsDiv) return;

            li.classList.add("is-editing");
            leftDiv.innerHTML = "";
            actionsDiv.innerHTML = "";

            const editBox = document.createElement("div");
            editBox.className = "day-edit-inputs";

            const editTitle = document.createElement("input");
            editTitle.type = "text";
            editTitle.className = "edit-task-input";
            editTitle.value = task.title;
            editTitle.placeholder = "Task name...";

            const editDesc = document.createElement("input");
            editDesc.type = "text";
            editDesc.className = "edit-task-input";
            editDesc.value = task.description || "";
            editDesc.placeholder = "Description (optional)...";

            editBox.appendChild(editTitle);
            editBox.appendChild(editDesc);

            const editColour = document.createElement("input");
            editColour.type = "hidden";
            editColour.value = task.colour || "";
            const colourGroup = document.createElement("div");
            colourGroup.className = "colour-swatch-group compact";
            colourGroup.appendChild(editColour);
            buildColourSwatches(colourGroup, editColour, (hex) => {
                li.classList.toggle("has-colour", Boolean(hex));
                li.style.setProperty("--day-task-colour", hex || "transparent");
            }, { includeNone: true });
            editBox.appendChild(colourGroup);

            leftDiv.appendChild(editBox);

            const saveBtn = document.createElement("button");
            saveBtn.type = "button";
            saveBtn.className = "ammend-task-btn save-btn";
            saveBtn.textContent = "Save";

            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.className = "ammend-task-btn cancel-btn";
            cancelBtn.textContent = "Cancel";

            const submitEdit = async () => {
                const updatedTitle = editTitle.value.trim();
                const updatedDesc = editDesc.value.trim();
                if (!updatedTitle) {
                    editTitle.classList.add("field-error");
                    editTitle.focus();
                    return;
                }
                await updateDayTask(task.id, updatedTitle, updatedDesc, editColour.value);
            };

            saveBtn.addEventListener("click", submitEdit);
            cancelBtn.addEventListener("click", () => renderDayTasks());

            editBox.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    submitEdit();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    renderDayTasks();
                }
            });

            actionsDiv.appendChild(saveBtn);
            actionsDiv.appendChild(cancelBtn);
            editTitle.focus();
        }

        function renderDayTasks() {
            if (!dayTaskListEl) return;
            dayTaskListEl.innerHTML = "";
            dayTasksState = sortDayTasksList(dayTasksState);
            updateDayTasksSummary();

            dayTasksState.forEach((task) => {
                const li = document.createElement("li");
                const classes = ["day-task-item"];
                if (task.completed) classes.push("completed");
                if (task.pinned) classes.push("pinned");
                if (task.colour) classes.push("has-colour");
                li.className = classes.join(" ");
                li.dataset.dayTaskId = task.id;
                if (task.colour) li.style.setProperty("--day-task-colour", task.colour);

                const leftDiv = document.createElement("div");
                leftDiv.className = "day-task-left";

                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.className = "day-task-checkbox";
                checkbox.checked = Boolean(task.completed);
                checkbox.setAttribute("aria-label", `Mark "${task.title}" as done`);
                checkbox.addEventListener("change", () => toggleDayTask(task.id));

                const textGroup = document.createElement("div");
                textGroup.className = "day-task-text-group";
                textGroup.addEventListener("click", () => toggleDayTask(task.id));

                const titleP = document.createElement("p");
                titleP.className = "day-task-title";
                if (task.pinned) {
                    const pinBadge = document.createElement("span");
                    pinBadge.className = "pinned-task-badge";
                    pinBadge.textContent = "Pinned";
                    titleP.appendChild(pinBadge);
                }
                titleP.appendChild(document.createTextNode(task.title));
                textGroup.appendChild(titleP);

                if (task.description) {
                    const descP = document.createElement("p");
                    descP.className = "day-task-desc";
                    descP.textContent = task.description;
                    textGroup.appendChild(descP);
                }

                leftDiv.appendChild(checkbox);
                leftDiv.appendChild(textGroup);

                const actionsDiv = document.createElement("div");
                actionsDiv.className = "day-task-actions";

                const pinBtn = document.createElement("button");
                pinBtn.type = "button";
                pinBtn.className = `ammend-task-btn day-pin-btn ${task.pinned ? "active-pin" : ""}`;
                pinBtn.textContent = task.pinned ? "Unpin" : "Pin";
                pinBtn.setAttribute("aria-pressed", String(Boolean(task.pinned)));
                pinBtn.addEventListener("click", () => togglePinDayTask(task.id));

                const editBtn = document.createElement("button");
                editBtn.type = "button";
                editBtn.className = "ammend-task-btn day-edit-btn";
                editBtn.textContent = "Edit";
                editBtn.addEventListener("click", () => enterDayTaskEditMode(li, task));

                const deleteBtn = document.createElement("button");
                deleteBtn.type = "button";
                deleteBtn.className = "ammend-task-btn delete day-delete-btn";
                deleteBtn.textContent = "Delete";
                deleteBtn.addEventListener("click", () => deleteDayTask(task.id, deleteBtn));

                actionsDiv.appendChild(pinBtn);
                actionsDiv.appendChild(editBtn);
                actionsDiv.appendChild(deleteBtn);

                li.appendChild(leftDiv);
                li.appendChild(actionsDiv);
                dayTaskListEl.appendChild(li);
            });
        }

        const dayTaskColourInput = document.getElementById("day-task-colour-inp");
        buildColourSwatches(document.getElementById("day-task-colour-swatches"), dayTaskColourInput, null, { includeNone: true });

        if (addDayTaskForm) {
            addDayTaskForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const title = dayTaskTitleInput?.value.trim() || "";
                const description = dayTaskDescInput?.value.trim() || "";
                const colour = dayTaskColourInput?.value || "";
                if (!title) {
                    dayTaskTitleInput?.classList.add("field-error");
                    return;
                }
                dayTaskTitleInput?.classList.remove("field-error");

                try {
                    await createDayTask(title, description, colour);
                    if (dayTaskTitleInput) dayTaskTitleInput.value = "";
                    if (dayTaskDescInput) dayTaskDescInput.value = "";
                    if (dayTaskColourInput) {
                        dayTaskColourInput.value = "";
                        dayTaskColourInput._syncSwatches?.();
                    }
                    dayTaskTitleInput?.focus();
                } catch (err) {
                    console.error("Error adding day task:", err);
                }
            });
        }

        if (dayTaskTitleInput) {
            dayTaskTitleInput.addEventListener("input", () => {
                dayTaskTitleInput.classList.remove("field-error");
            });
        }

        if (clearCompletedDayTasksBtn) {
            clearCompletedDayTasksBtn.addEventListener("click", () => clearCompletedDayTasks(clearCompletedDayTasksBtn));
        }

        updateDayTasksSummary();
        if (!isTestEnv) {
            loadDayTasksFromServer();
        }

        return {
            switchAppTab,
            renderDayTasks,
            loadDayTasksFromServer,
            setDayTasksState: (items) => {
                dayTasksState = Array.isArray(items) ? items : [];
                renderDayTasks();
            }
        };
    }

    return { initDayTasks };
});
