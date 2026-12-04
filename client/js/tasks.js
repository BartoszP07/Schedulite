(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.tasks = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initTasks({ utils, onTaskMutated, onTasksLoaded, deleteFeedback }) {
        const {
            isTestEnv,
            DEFAULT_TASK_COLOUR,
            getLocalDateString,
            getDeadlineBadgeInfo,
            getPriorityClass,
            getPriorityWeight,
            formatTimeWindow,
            getTaskTimestamp,
            buildColourSwatches,
            createFieldWrapper
        } = utils;

        const pendingDeletions = new Map();

        // Mobile bottom-sheet drawer controls for "New Task"
        const openCreateTaskBtn = document.getElementById("open-create-task-btn");
        const closeCreateTaskBtn = document.getElementById("close-create-task-btn");
        const mobileModalBackdrop = document.getElementById("mobile-modal-backdrop");
        const taskTitleInput = document.getElementById("task-title-inp");

        function openMobileTaskSheet() {
            document.body.classList.add("mobile-sheet-open");
            if (taskTitleInput) {
                setTimeout(() => taskTitleInput.focus(), 200);
            }
        }

        function closeMobileTaskSheet() {
            document.body.classList.remove("mobile-sheet-open");
        }

        if (openCreateTaskBtn) {
            openCreateTaskBtn.addEventListener("click", openMobileTaskSheet);
        }
        if (closeCreateTaskBtn) {
            closeCreateTaskBtn.addEventListener("click", closeMobileTaskSheet);
        }
        if (mobileModalBackdrop) {
            mobileModalBackdrop.addEventListener("click", closeMobileTaskSheet);
        }
        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && document.body.classList.contains("mobile-sheet-open")) {
                closeMobileTaskSheet();
            }
        });

        // Scheduled task list state & DOM
        const taskHolderDiv = document.getElementById("task-holder-div");
        const tasksSummaryBadge = document.getElementById("tasks-summary-badge");
        const emptyTasksMessage = document.getElementById("empty-tasks-message");
        let activeTaskFilter = "all";

        function extractTaskData(article) {
            const infoParagraphs = article.querySelectorAll(".info-holder .task-info p");

            const title = article.dataset.title ?? (infoParagraphs[0]?.textContent.replace(/\s+/g, " ").trim() || "");
            const description = article.dataset.description ?? (infoParagraphs[1]?.textContent.replace(/\s+/g, " ").trim() || "");
            const priority = article.dataset.priority ?? (infoParagraphs[2]?.textContent.trim() || "Low");

            const rawDeadlineText = infoParagraphs[3]?.textContent.replace(/\s+/g, " ").trim() || "";
            const dateMatch = rawDeadlineText.match(/\d{4}-\d{2}-\d{2}/);
            const deadline = article.dataset.deadline ?? (dateMatch ? dateMatch[0] : "");

            const start_time = article.dataset.startTime ?? "09:00";

            const rawDurationText = infoParagraphs[5]?.textContent.replace(/\s+/g, " ").trim() || "";
            const durationMatch = rawDurationText.match(/(\d+(?:\.\d+)?)/);
            const duration = article.dataset.duration ?? (durationMatch ? durationMatch[1] : "");

            const colour = article.dataset.colour || "#4285f4";

            return { title, description, priority, deadline, start_time, duration, colour };
        }

        function openTaskEditorById(taskId) {
            if (!taskHolderDiv || taskId === undefined || taskId === null) {
                return false;
            }
            const article = taskHolderDiv.querySelector(`.task-article[data-task-id="${String(taskId)}"]`);
            if (!article) {
                return false;
            }

            if (activeTaskFilter !== "all") {
                activeTaskFilter = "all";
                taskHolderDiv.querySelectorAll(".filter-pill").forEach((pill) => {
                    pill.classList.toggle("active-filter", pill.dataset.filter === "all");
                });
                updateTaskSummaryAndFilters();
            }

            if (typeof article.scrollIntoView === "function") {
                article.scrollIntoView({ behavior: "smooth", block: "center" });
            }
            enterTaskEditMode(article);
            return true;
        }

        function getOverdueTaskCount() {
            if (!taskHolderDiv) return 0;
            const allArticles = Array.from(taskHolderDiv.querySelectorAll(".task-article"));
            let overdueCount = 0;

            for (const article of allArticles) {
                const data = extractTaskData(article);
                const badge = getDeadlineBadgeInfo(data.deadline, data.start_time, data.duration);
                if (badge && badge.className === "overdue-badge") {
                    overdueCount += 1;
                }
            }
            return overdueCount;
        }

        function notifyTasksCountChanged() {
            if (typeof onTasksLoaded === "function") {
                onTasksLoaded(getOverdueTaskCount());
            }
        }

        function updateTaskSummaryAndFilters() {
            if (!taskHolderDiv) return;

            const allArticles = Array.from(taskHolderDiv.querySelectorAll(".task-article"));
            const todayStr = getLocalDateString();

            let visibleCount = 0;
            let totalHours = 0;

            allArticles.forEach((article) => {
                const data = extractTaskData(article);
                let matches = true;

                if (activeTaskFilter === "today") {
                    matches = data.deadline === todayStr;
                } else if (activeTaskFilter === "planned") {
                    matches = article.dataset.isPlannerTask === "1";
                } else if (activeTaskFilter !== "all") {
                    matches = (data.priority || "").toLowerCase() === activeTaskFilter.toLowerCase();
                }

                article.style.display = matches ? "" : "none";

                if (matches) {
                    visibleCount++;
                    totalHours += parseFloat(data.duration) || 0;
                }
            });

            if (tasksSummaryBadge) {
                const roundedHours = Math.round(totalHours * 100) / 100;
                const taskLabel = visibleCount === 1 ? "1 task" : `${visibleCount} tasks`;
                tasksSummaryBadge.textContent = `${taskLabel} · ${roundedHours} hrs`;
            }

            if (emptyTasksMessage) {
                if (allArticles.length === 0) {
                    emptyTasksMessage.textContent = "No tasks scheduled — you're all caught up!";
                    emptyTasksMessage.style.display = "block";
                } else if (visibleCount === 0) {
                    emptyTasksMessage.textContent = "No scheduled tasks match this filter.";
                    emptyTasksMessage.style.display = "block";
                } else {
                    emptyTasksMessage.style.display = "none";
                }
            }

            notifyTasksCountChanged();
        }

        function sortScheduledTasks() {
            if (!taskHolderDiv) return;

            const articles = Array.from(taskHolderDiv.querySelectorAll(".task-article"));
            if (articles.length > 1) {
                articles.sort((articleA, articleB) => {
                    const dataA = extractTaskData(articleA);
                    const dataB = extractTaskData(articleB);

                    const timeA = getTaskTimestamp(dataA);
                    const timeB = getTaskTimestamp(dataB);

                    // 1. Primary sort: Earliest deadline + start time at the top
                    if (timeA !== timeB) {
                        return timeA - timeB;
                    }

                    // 2. Secondary sort: Higher priority first (High > Medium > Low)
                    const priorityDiff = getPriorityWeight(dataB.priority) - getPriorityWeight(dataA.priority);
                    if (priorityDiff !== 0) {
                        return priorityDiff;
                    }

                    // 3. Tie-breaker: Longer duration first
                    return (Number(dataB.duration) || 0) - (Number(dataA.duration) || 0);
                });

                articles.forEach((article) => taskHolderDiv.appendChild(article));
            }

            updateTaskSummaryAndFilters();
        }

        function renderTaskInfoView(article, data) {
            if (data.id !== undefined) {
                article.dataset.taskId = data.id;
            }
            const colour = data.colour || "#4285f4";
            const startTime = data.start_time || "09:00";

            article.dataset.title = data.title;
            article.dataset.description = data.description;
            article.dataset.priority = data.priority;
            article.dataset.deadline = data.deadline;
            article.dataset.startTime = startTime;
            article.dataset.duration = data.duration;
            article.dataset.colour = colour;
            if (data.is_planner_task !== undefined) {
                article.dataset.isPlannerTask = data.is_planner_task ? "1" : "0";
            }

            const infoHolder = article.querySelector(".info-holder");
            if (!infoHolder) return;
            infoHolder.style.setProperty("--task-custom-colour", colour);

            while (infoHolder.children.length < 7) {
                const extraCell = document.createElement("div");
                extraCell.className = "task-info short-info";
                infoHolder.appendChild(extraCell);
            }

            const infoCells = article.querySelectorAll(".info-holder .task-info");
            if (infoCells.length < 7) return;

            infoCells[0].innerHTML = "";
            const titleP = document.createElement("p");
            if (article.dataset.isPlannerTask === "1") {
                const plannedBadge = document.createElement("span");
                plannedBadge.className = "planned-task-badge";
                plannedBadge.textContent = "Planned";
                titleP.appendChild(plannedBadge);
            }
            titleP.appendChild(document.createTextNode(data.title || "Untitled Task"));
            infoCells[0].appendChild(titleP);

            infoCells[1].innerHTML = "";
            const descP = document.createElement("p");
            descP.textContent = data.description || "No description";
            infoCells[1].appendChild(descP);

            infoCells[2].innerHTML = "";
            const priorityP = document.createElement("p");
            priorityP.className = `priority-text ${getPriorityClass(data.priority)}`;
            priorityP.textContent = data.priority;
            infoCells[2].appendChild(priorityP);

            infoCells[3].innerHTML = "";
            const deadlineP = document.createElement("p");
            const badgeInfo = getDeadlineBadgeInfo(data.deadline, startTime, data.duration);
            if (badgeInfo) {
                const badgeSpan = document.createElement("span");
                badgeSpan.className = `deadline-badge ${badgeInfo.className}`;
                badgeSpan.textContent = badgeInfo.text;
                deadlineP.appendChild(badgeSpan);
                deadlineP.appendChild(document.createTextNode(data.deadline));
            } else {
                deadlineP.textContent = `Due by ${data.deadline || "deadline"}`;
            }
            infoCells[3].appendChild(deadlineP);

            infoCells[4].innerHTML = "";
            const timeP = document.createElement("p");
            timeP.textContent = formatTimeWindow(startTime, data.duration);
            infoCells[4].appendChild(timeP);

            infoCells[5].innerHTML = "";
            const durationP = document.createElement("p");
            durationP.textContent = `${data.duration || "..."} hours`;
            infoCells[5].appendChild(durationP);

            infoCells[6].innerHTML = "";
            const colourSwatch = document.createElement("span");
            colourSwatch.className = "task-colour-badge";
            colourSwatch.style.backgroundColor = colour;
            colourSwatch.title = `Task colour: ${colour}`;
            infoCells[6].appendChild(colourSwatch);
        }

        function enterTaskEditMode(article) {
            if (article.classList.contains("is-editing")) return;

            const currentData = extractTaskData(article);
            article._originalTaskData = { ...currentData };
            article.classList.add("is-editing");

            const infoHolder = article.querySelector(".info-holder");
            if (!infoHolder) return;
            while (infoHolder.children.length < 7) {
                const extraCell = document.createElement("div");
                extraCell.className = "task-info short-info";
                infoHolder.appendChild(extraCell);
            }

            const infoCells = article.querySelectorAll(".info-holder .task-info");
            if (infoCells.length < 7) return;

            // 1. Title input
            const titleInput = document.createElement("input");
            titleInput.type = "text";
            titleInput.className = "edit-task-input";
            titleInput.dataset.editField = "title";
            titleInput.value = currentData.title;
            titleInput.placeholder = "Title";
            infoCells[0].innerHTML = "";
            infoCells[0].appendChild(createFieldWrapper("Title", titleInput));

            // 2. Description input
            const descInput = document.createElement("input");
            descInput.type = "text";
            descInput.className = "edit-task-input";
            descInput.dataset.editField = "description";
            descInput.value = currentData.description;
            descInput.placeholder = "Description";
            infoCells[1].innerHTML = "";
            infoCells[1].appendChild(createFieldWrapper("Description", descInput));

            // 3. Priority select
            const prioritySelect = document.createElement("select");
            prioritySelect.className = `edit-task-input edit-priority-select ${getPriorityClass(currentData.priority)}`;
            prioritySelect.dataset.editField = "priority";
            ["Low", "Medium", "High"].forEach((level) => {
                const option = document.createElement("option");
                option.value = level;
                option.textContent = level;
                if (level.toLowerCase() === currentData.priority.toLowerCase()) {
                    option.selected = true;
                }
                prioritySelect.appendChild(option);
            });
            prioritySelect.addEventListener("change", () => {
                prioritySelect.className = `edit-task-input edit-priority-select ${getPriorityClass(prioritySelect.value)}`;
            });
            infoCells[2].innerHTML = "";
            infoCells[2].appendChild(createFieldWrapper("Priority", prioritySelect));

            // 4. Deadline date input
            const deadlineInput = document.createElement("input");
            deadlineInput.type = "date";
            deadlineInput.className = "edit-task-input";
            deadlineInput.dataset.editField = "deadline";
            deadlineInput.value = currentData.deadline;
            infoCells[3].innerHTML = "";
            infoCells[3].appendChild(createFieldWrapper("Deadline", deadlineInput));

            // 5. Start time input
            const startTimeInput = document.createElement("input");
            startTimeInput.type = "time";
            startTimeInput.className = "edit-task-input";
            startTimeInput.dataset.editField = "start_time";
            startTimeInput.value = currentData.start_time || "09:00";
            infoCells[4].innerHTML = "";
            infoCells[4].appendChild(createFieldWrapper("Start Time", startTimeInput));

            // 6. Duration input
            const durationInput = document.createElement("input");
            durationInput.type = "text";
            durationInput.inputMode = "decimal";
            durationInput.className = "edit-task-input";
            durationInput.dataset.editField = "duration";
            durationInput.value = currentData.duration;
            durationInput.placeholder = "Hrs";
            infoCells[5].innerHTML = "";
            infoCells[5].appendChild(createFieldWrapper("Duration (hrs)", durationInput));

            // 7. Colour preset swatches
            const colourInput = document.createElement("input");
            colourInput.type = "hidden";
            colourInput.className = "edit-task-input edit-colour-input";
            colourInput.dataset.editField = "colour";
            colourInput.value = currentData.colour || DEFAULT_TASK_COLOUR;
            const colourGroup = document.createElement("div");
            colourGroup.className = "colour-swatch-group compact";
            colourGroup.appendChild(colourInput);
            buildColourSwatches(colourGroup, colourInput, (hex) => {
                infoHolder.style.setProperty("--task-custom-colour", hex);
            });
            infoCells[6].innerHTML = "";
            infoCells[6].appendChild(createFieldWrapper("Colour", colourGroup));

            // Swap Edit button to Save and add Cancel button
            const editBtn = article.querySelector("#edit-task-btn, .edit-task-btn");
            if (editBtn) {
                editBtn.textContent = "Save";
                editBtn.classList.add("save-btn");

                if (!article.querySelector(".cancel-btn")) {
                    const cancelBtn = document.createElement("button");
                    cancelBtn.type = "button";
                    cancelBtn.className = "ammend-task-btn cancel-btn";
                    cancelBtn.textContent = "Cancel";
                    editBtn.insertAdjacentElement("afterend", cancelBtn);
                }
            }

            titleInput.focus();
        }

        function exitTaskEditMode(article, dataToRender) {
            renderTaskInfoView(article, dataToRender);
            article.classList.remove("is-editing");
            delete article._originalTaskData;

            const editBtn = article.querySelector("#edit-task-btn, .edit-task-btn");
            if (editBtn) {
                editBtn.textContent = "Edit";
                editBtn.classList.remove("save-btn");
            }

            const cancelBtn = article.querySelector(".cancel-btn");
            if (cancelBtn) {
                cancelBtn.remove();
            }
        }

        async function updateTaskOnServer(taskId, taskData) {
            const response = await fetch(`/api/update-task/${encodeURIComponent(taskId)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(taskData)
            });

            const result = await response.json();
            if (!response.ok) {
                throw new Error(result.error || result.message || "Failed to update task");
            }
            return result;
        }

        async function saveTaskEdits(article) {
            const titleInp = article.querySelector('[data-edit-field="title"]');
            const descInp = article.querySelector('[data-edit-field="description"]');
            const priorityInp = article.querySelector('[data-edit-field="priority"]');
            const deadlineInp = article.querySelector('[data-edit-field="deadline"]');
            const startTimeInp = article.querySelector('[data-edit-field="start_time"]');
            const durationInp = article.querySelector('[data-edit-field="duration"]');
            const colourInp = article.querySelector('[data-edit-field="colour"]');

            const title = titleInp?.value.trim() || "";
            const description = descInp?.value.trim() || "";
            const priority = priorityInp?.value || "Low";
            const deadline = deadlineInp?.value.trim() || "";
            const start_time = startTimeInp?.value.trim() || "";
            const duration = durationInp?.value.trim() || "";
            const colour = colourInp?.value.trim() || "#4285f4";

            const isTitleValid = title.length > 0;
            const isDescValid = description.length > 0;
            const isDeadlineValid = deadline.length > 0 && !Number.isNaN(Date.parse(deadline));
            const isStartTimeValid = /^\d{2}:\d{2}$/.test(start_time);
            const isDurationValid = duration.length > 0 && !Number.isNaN(Number(duration)) && Number(duration) > 0;

            titleInp?.classList.toggle("field-error", !isTitleValid);
            descInp?.classList.toggle("field-error", !isDescValid);
            deadlineInp?.classList.toggle("field-error", !isDeadlineValid);
            startTimeInp?.classList.toggle("field-error", !isStartTimeValid);
            durationInp?.classList.toggle("field-error", !isDurationValid);

            if (!isTitleValid || !isDescValid || !isDeadlineValid || !isStartTimeValid || !isDurationValid) {
                const saveBtn = article.querySelector(".save-btn");
                if (saveBtn) {
                    saveBtn.classList.remove("shake-error");
                    void saveBtn.offsetWidth;
                    saveBtn.classList.add("shake-error");
                }
                return;
            }

            const updatedData = { title, description, priority, deadline, start_time, duration, colour };

            const taskId = article.dataset.taskId;
            if (taskId) {
                try {
                    await updateTaskOnServer(taskId, updatedData);
                    if (!isTestEnv && typeof onTaskMutated === "function") {
                        setTimeout(() => onTaskMutated(), 800);
                    }
                } catch (error) {
                    console.error("Error updating task on server:", error);
                }
            }

            exitTaskEditMode(article, updatedData);
            sortScheduledTasks();
        }

        function cancelTaskEdits(article) {
            const originalData = article._originalTaskData || extractTaskData(article);
            exitTaskEditMode(article, originalData);
        }

        async function deleteTaskFromServer(taskId, options = {}) {
            const fetchOptions = {
                method: "DELETE"
            };
            if (options.keepalive) {
                fetchOptions.keepalive = true;
            }

            const response = await fetch(`/api/delete-task/${encodeURIComponent(taskId)}`, fetchOptions);

            if (options.keepalive) {
                if (!response.ok) {
                    throw new Error("Failed to delete task");
                }
                return null;
            }

            const result = await response.json();
            if (!response.ok) {
                throw new Error(result.error || result.message || "Failed to delete task");
            }
            return result;
        }

        async function completeTaskOnServer(taskId) {
            const response = await fetch(`/api/complete-task/${encodeURIComponent(taskId)}`, {
                method: "DELETE"
            });

            const result = await response.json();
            if (!response.ok) {
                throw new Error(result.error || result.message || "Failed to complete task");
            }
            return result;
        }

        async function handleCompleteTask(article) {
            const taskId = article.dataset.taskId;
            if (taskId) {
                try {
                    await completeTaskOnServer(taskId);
                } catch (error) {
                    console.error("Error completing task on server:", error);
                }
            }
            article.remove();
            updateTaskSummaryAndFilters();
        }

        function restoreDeletedTaskArticle(article) {
            if (!taskHolderDiv || !article) return;

            if (!article.isConnected) {
                taskHolderDiv.appendChild(article);
            }
            sortScheduledTasks();

            if (!isTestEnv) {
                article.classList.remove("task-restored-highlight");
                void article.offsetWidth;
                article.classList.add("task-restored-highlight");
                setTimeout(() => {
                    article.classList.remove("task-restored-highlight");
                }, 650);
            }
        }

        async function handleDeleteTask(article, triggerButton = null) {
            if (!article) return;
            if (deleteFeedback && deleteFeedback.isConfirmModalOpen()) {
                return;
            }

            const rawData = article.classList.contains("is-editing") && article._originalTaskData
                ? { ...article._originalTaskData }
                : extractTaskData(article);

            const taskId = article.dataset.taskId;
            const taskData = {
                ...rawData,
                id: taskId,
                is_planner_task: article.dataset.isPlannerTask === "1"
            };

            if (deleteFeedback) {
                const confirmed = await deleteFeedback.openDeleteConfirmModal(taskData, triggerButton);
                if (!confirmed) {
                    return;
                }
            }

            if (article.classList.contains("is-editing")) {
                exitTaskEditMode(article, taskData);
            }

            article.remove();
            updateTaskSummaryAndFilters();

            if (!deleteFeedback) {
                if (taskId) {
                    try {
                        await deleteTaskFromServer(taskId);
                    } catch (error) {
                        console.error("Error deleting task on server:", error);
                    }
                }
                return;
            }

            if (taskId) {
                pendingDeletions.set(String(taskId), { article, taskData });
            }

            deleteFeedback.showUndoToast({
                message: `Deleted "${taskData.title || "Untitled Task"}"`,
                colour: taskData.colour || DEFAULT_TASK_COLOUR,
                durationMs: 5000,
                onUndo: () => {
                    if (taskId) {
                        pendingDeletions.delete(String(taskId));
                    }
                    restoreDeletedTaskArticle(article);
                },
                onCommit: async ({ useKeepalive = false } = {}) => {
                    if (taskId) {
                        pendingDeletions.delete(String(taskId));
                        try {
                            await deleteTaskFromServer(taskId, { keepalive: Boolean(useKeepalive) });
                        } catch (error) {
                            console.error("Error deleting task on server:", error);
                            if (!useKeepalive) {
                                restoreDeletedTaskArticle(article);
                            }
                        }
                    }
                }
            });
        }

        if (taskHolderDiv) {
            taskHolderDiv.addEventListener("click", (event) => {
                const button = event.target.closest("button");
                if (button) {
                    if (button.classList.contains("filter-pill")) {
                        activeTaskFilter = button.dataset.filter || "all";
                        taskHolderDiv.querySelectorAll(".filter-pill").forEach((pill) => {
                            pill.classList.toggle("active-filter", pill === button);
                        });
                        updateTaskSummaryAndFilters();
                        return;
                    }

                    const article = button.closest(".task-article");
                    if (!article) return;

                    if (button.id === "edit-task-btn" || button.classList.contains("edit-task-btn")) {
                        if (article.classList.contains("is-editing")) {
                            saveTaskEdits(article);
                        } else {
                            enterTaskEditMode(article);
                        }
                    } else if (button.classList.contains("cancel-btn")) {
                        cancelTaskEdits(article);
                    } else if (button.id === "complete-task-btn" || button.classList.contains("complete")) {
                        handleCompleteTask(article);
                    } else if (button.id === "delete-task-btn" || button.classList.contains("delete")) {
                        handleDeleteTask(article, button);
                    }
                    return;
                }

                // Toggle expand/collapse when clicking on a task's info-holder (outside of edit mode)
                const infoHolder = event.target.closest(".info-holder");
                if (infoHolder) {
                    const article = infoHolder.closest(".task-article");
                    if (!article || article.classList.contains("is-editing")) return;

                    const selection = window.getSelection();
                    if (selection && selection.toString().length > 0) return;

                    article.classList.toggle("is-expanded");
                }
            });

            taskHolderDiv.addEventListener("keydown", (event) => {
                const article = event.target.closest(".task-article.is-editing");
                if (!article) return;

                if (event.key === "Enter") {
                    event.preventDefault();
                    saveTaskEdits(article);
                } else if (event.key === "Escape") {
                    event.preventDefault();
                    cancelTaskEdits(article);
                }
            });
        }

        // Creating new tasks & live input validation
        const new_task_title_input = document.getElementById("task-title-inp");
        const new_task_description_input = document.getElementById("task-description-inp");
        const new_task_priority_input = document.getElementById("task-priority-inp");
        const new_task_deadline_input = document.getElementById("task-deadline-inp");
        const new_task_starttime_input = document.getElementById("task-starttime-inp");
        const new_task_duration_input = document.getElementById("task-duration-inp");
        const new_task_colour_input = document.getElementById("task-colour-inp");
        const create_task_btn = document.getElementById("create-task-btn");

        buildColourSwatches(document.getElementById("task-colour-swatches"), new_task_colour_input);

        const newTaskInputs = [
            new_task_title_input,
            new_task_description_input,
            new_task_priority_input,
            new_task_deadline_input,
            new_task_starttime_input,
            new_task_duration_input,
            new_task_colour_input
        ].filter(Boolean);

        function getNewTaskValidation() {
            const title = new_task_title_input?.value.trim() || "";
            const description = new_task_description_input?.value.trim() || "";
            const priority = new_task_priority_input?.value || "";
            const deadline = new_task_deadline_input?.value.trim() || "";
            const start_time = new_task_starttime_input?.value.trim() || "";
            const duration = new_task_duration_input?.value.trim() || "";
            const colour = new_task_colour_input?.value.trim() || "#4285f4";

            const validTitle = title.length > 0;
            const validDescription = description.length > 0;
            const validPriority = ["Low", "Medium", "High"].includes(priority);
            const validDeadline = deadline.length > 0 && !Number.isNaN(Date.parse(deadline));
            const validStartTime = /^\d{2}:\d{2}$/.test(start_time);
            const durationNum = Number(duration);
            const validDuration = duration.length > 0 && !Number.isNaN(durationNum) && durationNum > 0;
            const validColour = /^#[0-9A-Fa-f]{6}$/.test(colour);

            return {
                isValid: validTitle && validDescription && validPriority && validDeadline && validStartTime && validDuration && validColour,
                checks: {
                    title: validTitle,
                    description: validDescription,
                    priority: validPriority,
                    deadline: validDeadline,
                    start_time: validStartTime,
                    duration: validDuration,
                    colour: validColour
                },
                values: { title, description, priority, deadline, start_time, duration, colour }
            };
        }

        function updateScheduleButtonState() {
            if (!create_task_btn) return;
            const { isValid } = getNewTaskValidation();

            create_task_btn.classList.toggle("valid-task-input", isValid);
            create_task_btn.classList.toggle("invalid-task-input", !isValid);
        }

        function createTaskArticleElement(data) {
            const article = document.createElement("article");
            article.className = "task-article";

            const infoHolder = document.createElement("div");
            infoHolder.className = "info-holder";

            for (let i = 0; i < 7; i++) {
                const taskInfo = document.createElement("div");
                taskInfo.className = i >= 2 ? "task-info short-info" : "task-info";
                infoHolder.appendChild(taskInfo);
            }

            const buttonHolder = document.createElement("div");
            buttonHolder.className = "button-holder";

            const completeBtn = document.createElement("button");
            completeBtn.id = "complete-task-btn";
            completeBtn.className = "ammend-task-btn complete";
            completeBtn.textContent = "Complete";

            const editBtn = document.createElement("button");
            editBtn.id = "edit-task-btn";
            editBtn.className = "ammend-task-btn";
            editBtn.textContent = "Edit";

            const deleteBtn = document.createElement("button");
            deleteBtn.id = "delete-task-btn";
            deleteBtn.className = "ammend-task-btn delete";
            deleteBtn.textContent = "Delete";

            buttonHolder.appendChild(completeBtn);
            buttonHolder.appendChild(editBtn);
            buttonHolder.appendChild(deleteBtn);

            article.appendChild(infoHolder);
            article.appendChild(buttonHolder);

            renderTaskInfoView(article, data);
            return article;
        }

        async function saveTaskToServer(taskData) {
            const response = await fetch("/api/save-task", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(taskData)
            });

            const result = await response.json();
            if (!response.ok) {
                throw new Error(result.error || "Failed to save task");
            }
            return result;
        }

        async function loadTasksFromServer() {
            if (!taskHolderDiv) return;

            try {
                const response = await fetch("/api/get-tasks");
                if (!response.ok) {
                    throw new Error("Failed to fetch tasks");
                }

                const tasks = await response.json();
                if (!Array.isArray(tasks)) return;

                taskHolderDiv.querySelectorAll(".task-article").forEach((el) => el.remove());

                tasks.forEach((task) => {
                    if (task.id !== undefined && pendingDeletions.has(String(task.id))) {
                        return;
                    }
                    const article = createTaskArticleElement({
                        id: task.id,
                        title: task.title || "",
                        description: task.description || "",
                        priority: task.priority || "Low",
                        deadline: task.deadline || "",
                        start_time: task.start_time || "09:00",
                        duration: task.duration || "",
                        colour: task.colour || "#4285f4",
                        is_planner_task: Boolean(task.is_planner_task)
                    });
                    taskHolderDiv.appendChild(article);
                });

                sortScheduledTasks();
            } catch (error) {
                console.error("Error loading tasks from server:", error);
            }
        }

        async function handleCreateTask() {
            const { isValid, checks, values } = getNewTaskValidation();

            if (!isValid) {
                new_task_title_input?.classList.toggle("field-error", !checks.title);
                new_task_description_input?.classList.toggle("field-error", !checks.description);
                new_task_priority_input?.classList.toggle("field-error", !checks.priority);
                new_task_deadline_input?.classList.toggle("field-error", !checks.deadline);
                new_task_starttime_input?.classList.toggle("field-error", !checks.start_time);
                new_task_duration_input?.classList.toggle("field-error", !checks.duration);
                new_task_colour_input?.classList.toggle("field-error", !checks.colour);

                if (create_task_btn) {
                    create_task_btn.classList.remove("shake-error");
                    void create_task_btn.offsetWidth;
                    create_task_btn.classList.add("shake-error");
                }
                return;
            }

            let createdTaskId;
            try {
                const result = await saveTaskToServer(values);
                createdTaskId = result.taskId;
                if (!isTestEnv && typeof onTaskMutated === "function") {
                    setTimeout(() => onTaskMutated(), 800);
                }
            } catch (error) {
                console.error("Error saving task to server:", error);
            }

            if (taskHolderDiv) {
                const newArticle = createTaskArticleElement({ ...values, id: createdTaskId });
                taskHolderDiv.appendChild(newArticle);
                sortScheduledTasks();
            }

            if (new_task_title_input) new_task_title_input.value = "";
            if (new_task_description_input) new_task_description_input.value = "";
            if (new_task_priority_input) new_task_priority_input.value = "Low";
            if (new_task_deadline_input) new_task_deadline_input.value = "";
            if (new_task_starttime_input) new_task_starttime_input.value = "";
            if (new_task_duration_input) new_task_duration_input.value = "";
            if (new_task_colour_input) {
                new_task_colour_input.value = DEFAULT_TASK_COLOUR;
                new_task_colour_input._syncSwatches?.();
            }

            newTaskInputs.forEach((inputEl) => inputEl.classList.remove("field-error"));
            updateScheduleButtonState();
            closeMobileTaskSheet();
        }

        newTaskInputs.forEach((inputEl) => {
            const onFieldChange = () => {
                inputEl.classList.remove("field-error");
                updateScheduleButtonState();
            };
            inputEl.addEventListener("input", onFieldChange);
            inputEl.addEventListener("change", onFieldChange);

            inputEl.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    handleCreateTask();
                }
            });
        });

        if (create_task_btn) {
            create_task_btn.addEventListener("click", handleCreateTask);
        }

        updateScheduleButtonState();
        updateTaskSummaryAndFilters();
        if (!isTestEnv) {
            loadTasksFromServer();
        }

        return {
            openMobileTaskSheet,
            closeMobileTaskSheet,
            updateTaskSummaryAndFilters,
            sortScheduledTasks,
            extractTaskData,
            renderTaskInfoView,
            createTaskArticleElement,
            enterTaskEditMode,
            saveTaskEdits,
            cancelTaskEdits,
            getNewTaskValidation,
            updateScheduleButtonState,
            handleCreateTask,
            handleDeleteTask,
            loadTasksFromServer,
            openTaskEditorById,
            getOverdueTaskCount
        };
    }

    return { initTasks };
});
