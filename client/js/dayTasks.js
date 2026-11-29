(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.dayTasks = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initDayTasks({ utils, onLeaveSchedulerTab }) {
        const { isTestEnv, buildColourSwatches } = utils;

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
                dayTasksState = await res.json();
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

        async function deleteDayTask(id) {
            try {
                const res = await fetch(`/api/day-tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
                if (!res.ok) throw new Error("Failed to delete day task");
                await loadDayTasksFromServer();
            } catch (err) {
                console.error("Error deleting day task:", err);
            }
        }

        async function clearCompletedDayTasks() {
            try {
                const res = await fetch("/api/day-tasks/completed", { method: "DELETE" });
                if (!res.ok) throw new Error("Failed to clear completed day tasks");
                await loadDayTasksFromServer();
            } catch (err) {
                console.error("Error clearing completed day tasks:", err);
            }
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
                deleteBtn.addEventListener("click", () => deleteDayTask(task.id));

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
            clearCompletedDayTasksBtn.addEventListener("click", clearCompletedDayTasks);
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
