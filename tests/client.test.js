/**
 * @jest-environment jsdom
 */

const fs = require("fs");
const path = require("path");

describe("Schedulite Frontend — UI, Validation, Sorting & Edit Tests", () => {
    let clientModule;

    beforeEach(() => {
        // Load the real index.html body into JSDOM
        const htmlPath = path.resolve(__dirname, "../client/index.html");
        const htmlContent = fs.readFileSync(htmlPath, "utf8");
        document.documentElement.innerHTML = htmlContent;

        // Re-require script.js with a fresh DOM for each test
        jest.resetModules();
        clientModule = require("../client/script");
    });

    describe("Time Window & Priority Helpers", () => {
        test("formatTimeWindow calculates end time from start_time and duration", () => {
            expect(clientModule.formatTimeWindow("09:00", "2")).toBe("09:00 – 11:00");
            expect(clientModule.formatTimeWindow("14:30", "1.5")).toBe("14:30 – 16:00");
            expect(clientModule.formatTimeWindow("23:00", "2")).toBe("23:00 – 01:00");
            expect(clientModule.formatTimeWindow("", "2")).toBe("--:--");
        });

        test("getPriorityWeight orders High > Medium > Low", () => {
            expect(clientModule.getPriorityWeight("High")).toBeGreaterThan(clientModule.getPriorityWeight("Medium"));
            expect(clientModule.getPriorityWeight("Medium")).toBeGreaterThan(clientModule.getPriorityWeight("Low"));
        });
    });

    describe("Deadline Status Badges", () => {
        test("identifies Overdue, Due Today, and Tomorrow tasks", () => {
            const now = new Date();
            const yesterday = new Date(now);
            yesterday.setDate(now.getDate() - 1);
            const tomorrow = new Date(now);
            tomorrow.setDate(now.getDate() + 1);

            const yesterdayStr = clientModule.getLocalDateString(yesterday);
            const todayStr = clientModule.getLocalDateString(now);
            const tomorrowStr = clientModule.getLocalDateString(tomorrow);

            expect(clientModule.getDeadlineBadgeInfo(yesterdayStr, "12:00")).toEqual({
                text: "Overdue",
                className: "overdue-badge"
            });

            expect(clientModule.getDeadlineBadgeInfo(todayStr, "23:59")).toEqual({
                text: "Due Today",
                className: "today-badge"
            });

            expect(clientModule.getDeadlineBadgeInfo(tomorrowStr, "09:00")).toEqual({
                text: "Tomorrow",
                className: "tomorrow-badge"
            });

            const inFiveDays = new Date(now);
            inFiveDays.setDate(now.getDate() + 5);
            const inFiveDaysStr = clientModule.getLocalDateString(inFiveDays);

            expect(clientModule.getDeadlineBadgeInfo(inFiveDaysStr, "09:00")).toEqual({
                text: "5 days left",
                className: "countdown-badge"
            });
        });

        test("shows In Progress while within start_time + duration, and Overdue only after it ends", () => {
            const now = new Date();
            const formatHHMM = (d) =>
                `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

            // Started 30 minutes ago, lasts 2 hours -> In Progress
            const startedRecently = new Date(now.getTime() - 30 * 60 * 1000);
            expect(
                clientModule.getDeadlineBadgeInfo(
                    clientModule.getLocalDateString(startedRecently),
                    formatHHMM(startedRecently),
                    "2"
                )
            ).toEqual({
                text: "In Progress",
                className: "in-progress-badge"
            });

            // Started 2 hours ago, lasted 1 hour -> Overdue
            const finishedEarlier = new Date(now.getTime() - 2 * 60 * 60 * 1000);
            expect(
                clientModule.getDeadlineBadgeInfo(
                    clientModule.getLocalDateString(finishedEarlier),
                    formatHHMM(finishedEarlier),
                    "1"
                )
            ).toEqual({
                text: "Overdue",
                className: "overdue-badge"
            });
        });
    });

    describe("Live Input Validation & Schedule Button State", () => {
        test("starts with invalid-task-input class and switches to valid-task-input when all fields are valid", () => {
            const scheduleBtn = document.getElementById("create-task-btn");
            expect(scheduleBtn.classList.contains("invalid-task-input")).toBe(true);
            expect(scheduleBtn.classList.contains("valid-task-input")).toBe(false);

            document.getElementById("task-title-inp").value = "Finish Coursework";
            document.getElementById("task-description-inp").value = "Complete section 3";
            document.getElementById("task-priority-inp").value = "High";
            document.getElementById("task-deadline-inp").value = "2026-11-20";
            document.getElementById("task-starttime-inp").value = "13:00";
            document.getElementById("task-duration-inp").value = "2.5";
            document.getElementById("task-colour-inp").value = "#ff5500";

            document.getElementById("task-duration-inp").dispatchEvent(new Event("input"));

            expect(clientModule.getNewTaskValidation().isValid).toBe(true);
            expect(scheduleBtn.classList.contains("valid-task-input")).toBe(true);
            expect(scheduleBtn.classList.contains("invalid-task-input")).toBe(false);
        });

        test("rejects negative or non-numeric duration", () => {
            document.getElementById("task-title-inp").value = "Task";
            document.getElementById("task-description-inp").value = "Desc";
            document.getElementById("task-priority-inp").value = "Low";
            document.getElementById("task-deadline-inp").value = "2026-11-20";
            document.getElementById("task-starttime-inp").value = "10:00";
            document.getElementById("task-duration-inp").value = "-2";

            expect(clientModule.getNewTaskValidation().isValid).toBe(false);
            expect(clientModule.getNewTaskValidation().checks.duration).toBe(false);
        });
    });

    describe("Task Sorting, Editing & Filtering", () => {
        test("sorts tasks by earliest deadline + start time first, then priority, then duration", () => {
            const holder = document.getElementById("task-holder-div");

            const taskLate = clientModule.createTaskArticleElement({
                id: 1,
                title: "Later Task",
                description: "Desc",
                priority: "High",
                deadline: "2026-12-10",
                start_time: "09:00",
                duration: "1",
                colour: "#4285f4"
            });

            const taskSameDayLow = clientModule.createTaskArticleElement({
                id: 2,
                title: "Same Day Low Priority",
                description: "Desc",
                priority: "Low",
                deadline: "2026-11-05",
                start_time: "10:00",
                duration: "2",
                colour: "#4285f4"
            });

            const taskSameDayHigh = clientModule.createTaskArticleElement({
                id: 3,
                title: "Same Day High Priority",
                description: "Desc",
                priority: "High",
                deadline: "2026-11-05",
                start_time: "10:00",
                duration: "2",
                colour: "#4285f4"
            });

            holder.appendChild(taskLate);
            holder.appendChild(taskSameDayLow);
            holder.appendChild(taskSameDayHigh);

            clientModule.sortScheduledTasks();

            const titles = Array.from(holder.querySelectorAll(".task-article")).map(
                (el) => el.dataset.title
            );
            expect(titles).toEqual([
                "Same Day High Priority",
                "Same Day Low Priority",
                "Later Task"
            ]);

            const summaryBadge = document.getElementById("tasks-summary-badge");
            expect(summaryBadge.textContent).toBe("3 tasks · 5 hrs");
        });

        test("enters in-place edit mode for all 7 inputs and cancels cleanly", () => {
            const holder = document.getElementById("task-holder-div");
            const article = clientModule.createTaskArticleElement({
                id: 10,
                title: "Original Title",
                description: "Original Description",
                priority: "Medium",
                deadline: "2026-11-12",
                start_time: "14:00",
                duration: "3",
                colour: "#33b679"
            });
            holder.appendChild(article);

            clientModule.enterTaskEditMode(article);
            expect(article.classList.contains("is-editing")).toBe(true);
            expect(article.querySelectorAll(".edit-task-input")).toHaveLength(7);

            // Modify title input then cancel
            article.querySelector('[data-edit-field="title"]').value = "Changed Title";
            clientModule.cancelTaskEdits(article);

            expect(article.classList.contains("is-editing")).toBe(false);
            expect(article.dataset.title).toBe("Original Title");
        });

        test("disables Google Calendar button and reveals re-authenticate button when setGoogleButtonConnected is called", () => {
            const googleBtn = document.getElementById("google-calendar-btn");
            const reauthBtn = document.getElementById("google-reauth-btn");
            clientModule.setGoogleButtonConnected();

            expect(googleBtn.classList.contains("connected")).toBe(true);
            expect(googleBtn.hasAttribute("href")).toBe(false);
            expect(googleBtn.getAttribute("aria-disabled")).toBe("true");
            expect(reauthBtn.classList.contains("hidden-btn")).toBe(false);
            expect(reauthBtn.getAttribute("href")).toBe("/api/auth/google?reauth=1");
        });

        test("shows expired warning and re-auth link when setGoogleButtonExpired is called", () => {
            const googleBtn = document.getElementById("google-calendar-btn");
            const reauthBtn = document.getElementById("google-reauth-btn");
            clientModule.setGoogleButtonExpired();

            expect(googleBtn.classList.contains("expired")).toBe(true);
            expect(googleBtn.classList.contains("connected")).toBe(false);
            expect(googleBtn.getAttribute("href")).toBe("/api/auth/google?reauth=1");
            expect(googleBtn.textContent).toContain("Expired");
            expect(reauthBtn.classList.contains("hidden-btn")).toBe(true);
        });
    });

    describe("Tab Navigation & Day Tasks View", () => {
        test("switches cleanly between Scheduler, Day Tasks, and Week Planner tabs locally", () => {
            const schedulerView = document.getElementById("scheduler-tab-view");
            const dayTasksView = document.getElementById("day-tasks-tab-view");
            const weekPlannerView = document.getElementById("week-planner-tab-view");

            expect(schedulerView.classList.contains("active-view")).toBe(true);
            expect(dayTasksView.classList.contains("hidden-view")).toBe(true);
            expect(weekPlannerView.classList.contains("hidden-view")).toBe(true);

            clientModule.switchAppTab("day-tasks");
            expect(schedulerView.classList.contains("hidden-view")).toBe(true);
            expect(dayTasksView.classList.contains("active-view")).toBe(true);
            expect(weekPlannerView.classList.contains("hidden-view")).toBe(true);

            clientModule.switchAppTab("week-planner");
            expect(schedulerView.classList.contains("hidden-view")).toBe(true);
            expect(dayTasksView.classList.contains("hidden-view")).toBe(true);
            expect(weekPlannerView.classList.contains("active-view")).toBe(true);

            clientModule.switchAppTab("scheduler");
            expect(schedulerView.classList.contains("active-view")).toBe(true);
            expect(dayTasksView.classList.contains("hidden-view")).toBe(true);
            expect(weekPlannerView.classList.contains("hidden-view")).toBe(true);
        });

        test("renders quick tasks list, sorts pinned tasks to the top, and updates summary badge", () => {
            clientModule.setDayTasksState([
                { id: 1, title: "Write lab report", description: "COMP2261", completed: false, pinned: false },
                { id: 2, title: "Gym session", description: "Push day", completed: true, pinned: false },
                { id: 3, title: "Urgent pinned note", description: "Top priority", completed: false, pinned: true }
            ]);

            const badge = document.getElementById("day-tasks-summary-badge");
            expect(badge.textContent).toBe("2 to do · 1 done");

            const items = document.querySelectorAll("#day-task-list .day-task-item");
            expect(items).toHaveLength(3);
            expect(items[0].classList.contains("pinned")).toBe(true);
            expect(items[0].querySelector(".pinned-task-badge")?.textContent).toBe("Pinned");
            expect(items[2].classList.contains("completed")).toBe(true);
        });

        test("toggles dark mode and persists theme preference in localStorage", () => {
            const themeBtn = document.getElementById("theme-toggle-btn");
            expect(document.body.classList.contains("dark-mode")).toBe(false);

            clientModule.toggleTheme();
            expect(document.body.classList.contains("dark-mode")).toBe(true);
            expect(themeBtn.textContent).toContain("Light");
            expect(localStorage.getItem("schedulite_theme")).toBe("dark");

            clientModule.toggleTheme();
            expect(document.body.classList.contains("dark-mode")).toBe(false);
            expect(themeBtn.textContent).toContain("Dark");
            expect(localStorage.getItem("schedulite_theme")).toBe("light");
        });
    });

    describe("Week Planner UI & Controls", () => {
        test("toggles the saved scheduling rules panel and computes week ranges", () => {
            const rulesPanel = document.getElementById("planner-rules-panel");
            const toggleBtn = document.getElementById("toggle-planner-rules-btn");

            expect(rulesPanel.classList.contains("hidden-btn")).toBe(true);
            clientModule.toggleRulesPanel();
            expect(rulesPanel.classList.contains("hidden-btn")).toBe(false);
            expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");

            const range = clientModule.computeLocalWeekRange("coming", new Date(2026, 10, 29));
            expect(range).toEqual({ startDate: "2026-11-30", endDate: "2026-12-06" });
        });

        test("renders Planned badge on planned tasks and filters by Planned pill", () => {
            const holder = document.getElementById("task-holder-div");
            const manualArticle = clientModule.createTaskArticleElement({
                id: 10,
                title: "Manual Task",
                description: "Desc",
                priority: "High",
                deadline: "2026-12-01",
                start_time: "09:00",
                duration: "1",
                colour: "#d50000",
                is_planner_task: false
            });
            const plannedArticle = clientModule.createTaskArticleElement({
                id: 11,
                title: "Gym Session",
                description: "Location: Gym",
                priority: "Medium",
                deadline: "2026-12-01",
                start_time: "21:30",
                duration: "1",
                colour: "#0b8043",
                is_planner_task: true
            });

            holder.appendChild(manualArticle);
            holder.appendChild(plannedArticle);

            expect(plannedArticle.querySelector(".planned-task-badge")?.textContent).toBe("Planned");
            expect(manualArticle.querySelector(".planned-task-badge")).toBeNull();

            const plannedFilterPill = holder.querySelector('.filter-pill[data-filter="planned"]');
            plannedFilterPill.click();

            expect(manualArticle.style.display).toBe("none");
            expect(plannedArticle.style.display).toBe("");
        });

        test("updates the auto-plan badge when toggling automatic weekly scheduling", () => {
            const badge = document.getElementById("planner-auto-badge");
            const checkbox = document.getElementById("planner-auto-enabled");
            const daySelect = document.getElementById("planner-auto-day");
            const timeInput = document.getElementById("planner-auto-time");

            expect(badge.textContent).toBe("Auto: Sun 20:00");

            daySelect.value = "6";
            timeInput.value = "21:00";
            daySelect.dispatchEvent(new Event("change"));
            expect(badge.textContent).toBe("Auto: Sat 21:00");

            checkbox.checked = false;
            checkbox.dispatchEvent(new Event("change"));
            expect(badge.textContent).toBe("Auto: Off");
            expect(badge.classList.contains("auto-disabled")).toBe(true);
            expect(daySelect.disabled).toBe(true);
            expect(timeInput.disabled).toBe(true);
        });
    });

    describe("Adjustable Category Colour Rules Modal", () => {
        test("allows adding, editing, deleting, and saving colour mapping rules", async () => {
            const initialCategories = [
                { category_key: "deadlines", label: "Deadlines", description: "Exams & coursework", colour: "#d50000" },
                { category_key: "admin", label: "Admin", description: "Bills", colour: "#616161" }
            ];

            global.fetch = jest.fn((url, opts = {}) => {
                if (url === "/api/email-categories" && (!opts.method || opts.method === "GET")) {
                    return Promise.resolve({
                        ok: true,
                        json: async () => ({ categories: initialCategories, autoSyncInterval: 15 })
                    });
                }
                if (url === "/api/email-categories" && opts.method === "PUT") {
                    const parsed = JSON.parse(opts.body);
                    return Promise.resolve({
                        ok: true,
                        json: async () => ({ success: true, categories: parsed.categories, autoSyncInterval: parsed.autoSyncInterval })
                    });
                }
                return Promise.resolve({ ok: true, json: async () => ({}) });
            });

            // Open modal via button click
            document.getElementById("email-settings-btn").click();
            await new Promise((r) => setTimeout(r, 10));

            expect(document.documentElement.classList.contains("email-settings-open")).toBe(true);
            expect(document.body.classList.contains("email-settings-open")).toBe(true);

            let cards = document.querySelectorAll("#category-rules-container .category-rule-card");
            expect(cards).toHaveLength(2);

            // Delete second rule ("Admin")
            cards[1].querySelector(".delete-category-rule-btn").click();
            cards = document.querySelectorAll("#category-rules-container .category-rule-card");
            expect(cards).toHaveLength(1);

            // Add a new rule
            document.getElementById("add-category-rule-btn").click();
            cards = document.querySelectorAll("#category-rules-container .category-rule-card");
            expect(cards).toHaveLength(2);

            // Attempting to save with an empty new rule name shows validation error and does not PUT
            const putCallsBefore = global.fetch.mock.calls.filter(([, o]) => o && o.method === "PUT").length;
            document.getElementById("save-settings-btn").click();
            await new Promise((r) => setTimeout(r, 10));
            const errorEl = document.getElementById("category-rules-error");
            expect(errorEl.classList.contains("hidden-btn")).toBe(false);
            expect(global.fetch.mock.calls.filter(([, o]) => o && o.method === "PUT").length).toBe(putCallsBefore);

            // Fill in the new rule and pick Sage (#33b679)
            const newCard = cards[1];
            newCard.querySelector(".category-rule-label-input").value = "Gym & Sports";
            newCard.querySelector(".category-rule-desc-input").value = "Gym classes and bookings";
            newCard.querySelector('.colour-swatch[data-colour="#33b679"]').click();

            // Save rules
            document.getElementById("save-settings-btn").click();
            await new Promise((r) => setTimeout(r, 10));

            const putCall = global.fetch.mock.calls.find(([u, o]) => u === "/api/email-categories" && o && o.method === "PUT");
            expect(putCall).toBeDefined();
            const sentPayload = JSON.parse(putCall[1].body);
            expect(sentPayload.replace).toBe(true);
            expect(sentPayload.categories).toEqual([
                { category_key: "deadlines", label: "Deadlines", description: "Exams & coursework", colour: "#d50000" },
                { category_key: "", label: "Gym & Sports", description: "Gym classes and bookings", colour: "#33b679" }
            ]);

            // Closing modal unlocks background scroll
            document.getElementById("close-settings-modal-btn").click();
            expect(document.documentElement.classList.contains("email-settings-open")).toBe(false);
            expect(document.body.classList.contains("email-settings-open")).toBe(false);
        });
    });

    describe("Compact Header Menu & Status Indicator", () => {
        test("toggles header menu panel open/closed, closes on outside click and Escape, and reflects Google status dot", () => {
            const menuBtn = document.getElementById("header-menu-btn");
            const menuPanel = document.getElementById("header-menu-panel");
            const statusDot = document.getElementById("header-status-dot");

            expect(menuPanel.classList.contains("hidden-btn")).toBe(true);
            expect(menuBtn.getAttribute("aria-expanded")).toBe("false");

            // Click trigger to open
            menuBtn.click();
            expect(menuPanel.classList.contains("hidden-btn")).toBe(false);
            expect(menuBtn.getAttribute("aria-expanded")).toBe("true");

            // Click outside closes menu
            document.getElementById("main-title").click();
            expect(menuPanel.classList.contains("hidden-btn")).toBe(true);
            expect(menuBtn.getAttribute("aria-expanded")).toBe("false");

            // Open again and press Escape
            menuBtn.click();
            expect(menuPanel.classList.contains("hidden-btn")).toBe(false);
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            expect(menuPanel.classList.contains("hidden-btn")).toBe(true);

            // Status dot updates with Google connection states
            clientModule.setGoogleButtonConnected(true, true);
            expect(statusDot.classList.contains("status-connected")).toBe(true);
            expect(menuBtn.classList.contains("needs-attention")).toBe(false);

            clientModule.setGoogleButtonConnected(false, true);
            expect(statusDot.classList.contains("status-attention")).toBe(true);
            expect(menuBtn.classList.contains("needs-attention")).toBe(true);

            clientModule.setGoogleButtonExpired();
            expect(statusDot.classList.contains("status-expired")).toBe(true);
            expect(menuBtn.classList.contains("needs-attention")).toBe(true);

            clientModule.setGoogleButtonDisconnected();
            expect(statusDot.classList.contains("status-connected")).toBe(false);
            expect(statusDot.classList.contains("status-attention")).toBe(false);
            expect(statusDot.classList.contains("status-expired")).toBe(false);
            expect(menuBtn.classList.contains("needs-attention")).toBe(false);
        });
    });

    describe("Voice Assistant Call UI", () => {
        test("opens/closes voice panel and sends a command with action pills", async () => {
            const fab = document.getElementById("voice-assistant-fab");
            const panel = document.getElementById("voice-assistant-panel");

            expect(panel.classList.contains("hidden-btn")).toBe(true);
            fab.click();
            expect(panel.classList.contains("hidden-btn")).toBe(false);

            global.fetch = jest.fn(async (url) => {
                if (url === "/api/voice/chat") {
                    return {
                        ok: true,
                        json: async () => ({
                            reply: "Scheduled Gym Session for Friday at 9 PM.",
                            interactionId: "int-voice-1",
                            actions: ['Scheduled "Gym Session"'],
                            mutated: { tasks: false, dayTasks: false }
                        })
                    };
                }
                return { ok: false, status: 503, json: async () => ({ fallback: "browser" }) };
            });

            const res = await clientModule.voiceAssistantApi.sendMessageToAssistant("Schedule gym Friday at 9pm");
            expect(res.interactionId).toBe("int-voice-1");
            expect(document.getElementById("voice-transcript-log").textContent).toContain("Scheduled Gym Session for Friday at 9 PM.");
            expect(document.getElementById("voice-transcript-log").textContent).toContain('✓ Scheduled "Gym Session"');

            document.getElementById("voice-close-btn").click();
            expect(panel.classList.contains("hidden-btn")).toBe(true);
        });
    });

    describe("Delete Event Warning Modal & 5-Second Undo Toast", () => {
        beforeEach(() => {
            jest.useFakeTimers();
            global.fetch = jest.fn(async () => ({
                ok: true,
                json: async () => ({ message: "Task successfully deleted" })
            }));
        });

        afterEach(() => {
            jest.useRealTimers();
            delete global.fetch;
        });

        function createSampleTask(overrides = {}) {
            const holder = document.getElementById("task-holder-div");
            const article = clientModule.createTaskArticleElement({
                id: 42,
                title: "COMP2261 Lab Submission",
                description: "Upload practical report",
                priority: "High",
                deadline: "2026-12-15",
                start_time: "14:00",
                duration: "2",
                colour: "#d50000",
                ...overrides
            });
            holder.appendChild(article);
            clientModule.sortScheduledTasks();
            return article;
        }

        async function flushMicrotasks() {
            await Promise.resolve();
            await Promise.resolve();
        }

        test("clicking Delete opens warning modal with event details without removing task or calling fetch", () => {
            const article = createSampleTask();
            const deleteBtn = article.querySelector("#delete-task-btn");

            deleteBtn.click();

            const backdrop = document.getElementById("delete-confirm-backdrop");
            expect(backdrop.classList.contains("open")).toBe(true);
            expect(backdrop.getAttribute("aria-hidden")).toBe("false");
            expect(document.documentElement.classList.contains("delete-confirm-open")).toBe(true);
            expect(document.body.classList.contains("delete-confirm-open")).toBe(true);

            expect(document.getElementById("delete-confirm-event-title").textContent).toBe("COMP2261 Lab Submission");
            expect(document.getElementById("delete-confirm-event-meta").textContent).toBe("2026-12-15 · 14:00 – 16:00");
            expect(document.getElementById("delete-confirm-event-priority").textContent).toBe("High");
            expect(document.getElementById("delete-confirm-preview").style.getPropertyValue("--confirm-event-colour")).toBe("#d50000");

            expect(article.isConnected).toBe(true);
            expect(global.fetch).not.toHaveBeenCalled();
        });

        test("cancelling via Keep Event button, Escape key, or backdrop preserves the event and makes 0 DELETE requests", async () => {
            const article = createSampleTask();
            const deleteBtn = article.querySelector("#delete-task-btn");
            const backdrop = document.getElementById("delete-confirm-backdrop");

            // 1. Cancel via Keep Event button
            deleteBtn.click();
            expect(backdrop.classList.contains("open")).toBe(true);
            document.getElementById("delete-confirm-cancel-btn").click();
            await flushMicrotasks();

            expect(backdrop.classList.contains("open")).toBe(false);
            expect(document.body.classList.contains("delete-confirm-open")).toBe(false);
            expect(article.isConnected).toBe(true);

            // 2. Cancel via Escape key
            deleteBtn.click();
            expect(backdrop.classList.contains("open")).toBe(true);
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            await flushMicrotasks();

            expect(backdrop.classList.contains("open")).toBe(false);
            expect(article.isConnected).toBe(true);

            // 3. Cancel via clicking backdrop directly
            deleteBtn.click();
            expect(backdrop.classList.contains("open")).toBe(true);
            backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flushMicrotasks();

            expect(backdrop.classList.contains("open")).toBe(false);
            expect(article.isConnected).toBe(true);
            expect(global.fetch).not.toHaveBeenCalled();
        });

        test("confirming deletion removes the event, shows 5-second Undo toast, and delays DELETE until timer expires", async () => {
            const article = createSampleTask();
            article.querySelector("#delete-task-btn").click();

            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(document.getElementById("delete-confirm-backdrop").classList.contains("open")).toBe(false);
            expect(article.isConnected).toBe(false);
            expect(document.getElementById("tasks-summary-badge").textContent).toBe("0 tasks · 0 hrs");

            const toast = document.getElementById("undo-toast");
            expect(toast.classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("undo-toast-text").textContent).toBe('Deleted "COMP2261 Lab Submission"');
            expect(document.getElementById("undo-toast-countdown").textContent).toBe("5s");
            expect(global.fetch).not.toHaveBeenCalled();

            // Advance 2 seconds -> still waiting, countdown updates
            jest.advanceTimersByTime(2000);
            expect(document.getElementById("undo-toast-countdown").textContent).toBe("3s");
            expect(global.fetch).not.toHaveBeenCalled();

            // Advance remaining 3 seconds -> commits DELETE
            jest.advanceTimersByTime(3000);
            await flushMicrotasks();

            expect(toast.classList.contains("hidden-btn")).toBe(true);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith("/api/delete-task/42", { method: "DELETE" });
        });

        test("clicking Undo within 5 seconds restores the event in sorted order and prevents any DELETE request", async () => {
            const laterArticle = createSampleTask({
                id: 101,
                title: "Later Event",
                deadline: "2026-12-20",
                start_time: "10:00",
                duration: "1",
                priority: "Low"
            });
            const earlierArticle = createSampleTask({
                id: 100,
                title: "Earlier Event",
                deadline: "2026-12-10",
                start_time: "09:00",
                duration: "2",
                priority: "High"
            });

            earlierArticle.querySelector("#delete-task-btn").click();
            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(earlierArticle.isConnected).toBe(false);
            expect(document.getElementById("tasks-summary-badge").textContent).toBe("1 task · 1 hrs");

            jest.advanceTimersByTime(2000);
            document.getElementById("undo-toast-btn").click();
            await flushMicrotasks();

            expect(document.getElementById("undo-toast").classList.contains("hidden-btn")).toBe(true);
            expect(earlierArticle.isConnected).toBe(true);
            expect(laterArticle.isConnected).toBe(true);

            const titles = Array.from(document.querySelectorAll("#task-holder-div .task-article")).map(
                (el) => el.dataset.title
            );
            expect(titles).toEqual(["Earlier Event", "Later Event"]);
            expect(document.getElementById("tasks-summary-badge").textContent).toBe("2 tasks · 3 hrs");

            // Advancing well past 5 seconds must not trigger any DELETE
            jest.advanceTimersByTime(6000);
            await flushMicrotasks();
            expect(global.fetch).not.toHaveBeenCalled();
        });

        test("confirming a second deletion commits the first deletion immediately and starts a fresh 5s toast", async () => {
            const firstArticle = createSampleTask({ id: 201, title: "First Event" });
            const secondArticle = createSampleTask({ id: 202, title: "Second Event", deadline: "2026-12-16" });

            firstArticle.querySelector("#delete-task-btn").click();
            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(global.fetch).not.toHaveBeenCalled();

            jest.advanceTimersByTime(2000);
            secondArticle.querySelector("#delete-task-btn").click();
            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith("/api/delete-task/201", { method: "DELETE" });
            expect(document.getElementById("undo-toast-text").textContent).toBe('Deleted "Second Event"');
            expect(document.getElementById("undo-toast-countdown").textContent).toBe("5s");

            jest.advanceTimersByTime(5000);
            await flushMicrotasks();

            expect(global.fetch).toHaveBeenCalledTimes(2);
            expect(global.fetch).toHaveBeenLastCalledWith("/api/delete-task/202", { method: "DELETE" });
        });

        test("dismissing the Undo toast immediately commits the pending deletion", async () => {
            const article = createSampleTask({ id: 303, title: "Dismissed Event" });
            article.querySelector("#delete-task-btn").click();
            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(global.fetch).not.toHaveBeenCalled();

            document.getElementById("undo-toast-close-btn").click();
            await flushMicrotasks();

            expect(document.getElementById("undo-toast").classList.contains("hidden-btn")).toBe(true);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith("/api/delete-task/303", { method: "DELETE" });
        });

        test("deleting a Day Task opens the task warning modal, supports Undo, and delays DELETE by 5 seconds", async () => {
            clientModule.switchAppTab("day-tasks");
            clientModule.setDayTasksState([
                { id: 501, title: "Buy milk", description: "Whole milk", completed: false, pinned: true, colour: "#33b679" },
                { id: 502, title: "Read notes", description: "", completed: false, pinned: false, colour: "" }
            ]);

            const firstItem = document.querySelector('#day-task-list .day-task-item[data-day-task-id="501"]');
            firstItem.querySelector(".day-delete-btn").click();

            const backdrop = document.getElementById("delete-confirm-backdrop");
            expect(backdrop.classList.contains("open")).toBe(true);
            expect(document.getElementById("delete-confirm-title").textContent).toBe("Delete this task?");
            expect(document.getElementById("delete-confirm-confirm-btn").textContent).toBe("Delete Task");
            expect(document.getElementById("delete-confirm-event-title").textContent).toBe("Buy milk");
            expect(document.getElementById("delete-confirm-event-meta").textContent).toBe("Whole milk");
            expect(document.getElementById("delete-confirm-event-priority").textContent).toBe("Pinned");
            expect(global.fetch).not.toHaveBeenCalled();

            // Cancel preserves task
            document.getElementById("delete-confirm-cancel-btn").click();
            await flushMicrotasks();
            expect(backdrop.classList.contains("open")).toBe(false);
            expect(document.querySelectorAll("#day-task-list .day-task-item")).toHaveLength(2);

            // Confirm deletion -> removes from list, shows Undo toast
            firstItem.querySelector(".day-delete-btn").click();
            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(document.querySelectorAll("#day-task-list .day-task-item")).toHaveLength(1);
            expect(document.getElementById("undo-toast").classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("undo-toast-text").textContent).toBe('Deleted "Buy milk"');
            expect(global.fetch).not.toHaveBeenCalled();

            // Click Undo -> restores pinned task with 0 DELETE calls
            document.getElementById("undo-toast-btn").click();
            await flushMicrotasks();

            expect(document.querySelectorAll("#day-task-list .day-task-item")).toHaveLength(2);
            expect(document.querySelectorAll("#day-task-list .day-task-item")[0].dataset.dayTaskId).toBe("501");

            jest.advanceTimersByTime(6000);
            await flushMicrotasks();
            expect(global.fetch).not.toHaveBeenCalled();

            // Delete again and let 5s expire -> commits DELETE /api/day-tasks/501
            document.querySelector('#day-task-list .day-task-item[data-day-task-id="501"] .day-delete-btn').click();
            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            jest.advanceTimersByTime(5000);
            await flushMicrotasks();
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith("/api/day-tasks/501", { method: "DELETE" });
        });

        test("clearing ticked Day Tasks opens confirmation modal and supports 5-second Undo", async () => {
            clientModule.switchAppTab("day-tasks");
            clientModule.setDayTasksState([
                { id: 601, title: "Done one", description: "", completed: true, pinned: false, colour: "#4285f4" },
                { id: 602, title: "Done two", description: "", completed: true, pinned: false, colour: "#0b8043" },
                { id: 603, title: "Still active", description: "", completed: false, pinned: false, colour: "" }
            ]);

            const clearBtn = document.getElementById("clear-completed-day-tasks-btn");
            clearBtn.click();

            expect(document.getElementById("delete-confirm-backdrop").classList.contains("open")).toBe(true);
            expect(document.getElementById("delete-confirm-title").textContent).toBe("Clear 2 ticked tasks?");
            expect(document.getElementById("delete-confirm-confirm-btn").textContent).toBe("Clear Tasks");

            document.getElementById("delete-confirm-confirm-btn").click();
            await flushMicrotasks();

            expect(document.querySelectorAll("#day-task-list .day-task-item")).toHaveLength(1);
            expect(document.getElementById("undo-toast").classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("undo-toast-text").textContent).toBe("Cleared 2 ticked tasks");
            expect(global.fetch).not.toHaveBeenCalled();

            document.getElementById("undo-toast-btn").click();
            await flushMicrotasks();

            expect(document.querySelectorAll("#day-task-list .day-task-item")).toHaveLength(3);
            jest.advanceTimersByTime(6000);
            await flushMicrotasks();
            expect(global.fetch).not.toHaveBeenCalled();
        });
    });

    describe("Mobile Home Screen Alerts & Overdue Check-In Modal", () => {
        const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
        const originalStandaloneDescriptor = Object.getOwnPropertyDescriptor(window.navigator, "standalone");
        const originalMatchMedia = window.matchMedia;
        const originalFetch = global.fetch;

        afterEach(() => {
            if (originalUserAgentDescriptor) {
                Object.defineProperty(window.navigator, "userAgent", originalUserAgentDescriptor);
            }
            if (originalStandaloneDescriptor) {
                Object.defineProperty(window.navigator, "standalone", originalStandaloneDescriptor);
            } else {
                delete window.navigator.standalone;
            }
            window.matchMedia = originalMatchMedia;
            global.fetch = originalFetch;
            window.localStorage.clear();
        });

        function mockMobileEnvironment({ userAgent, standalone }) {
            Object.defineProperty(window.navigator, "userAgent", {
                configurable: true,
                get: () => userAgent
            });
            Object.defineProperty(window.navigator, "standalone", {
                configurable: true,
                get: () => standalone
            });
            window.matchMedia = jest.fn((query) => ({
                matches: query === "(display-mode: standalone)" ? standalone : false,
                media: query,
                addEventListener: jest.fn(),
                removeEventListener: jest.fn()
            }));
        }

        test("keeps Mobile Alerts menu and banner hidden on desktop browsers", () => {
            mockMobileEnvironment({
                userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0",
                standalone: false
            });

            clientModule.pushNotificationsApi.applyEnvironmentVisibility();

            expect(document.getElementById("mobile-push-menu-section").classList.contains("hidden-btn")).toBe(true);
            expect(document.getElementById("mobile-push-banner").classList.contains("hidden-btn")).toBe(true);
        });

        test("shows Add to Home Screen hint on mobile browser when not installed as Home Screen PWA", () => {
            mockMobileEnvironment({
                userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
                standalone: false
            });

            clientModule.pushNotificationsApi.applyEnvironmentVisibility();

            expect(document.getElementById("mobile-push-menu-section").classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("mobile-push-install-hint").classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("mobile-push-toggle-btn").classList.contains("hidden-btn")).toBe(true);
            expect(document.getElementById("mobile-push-banner").classList.contains("hidden-btn")).toBe(true);
        });

        test("shows toggle button and opt-in banner on mobile Home Screen standalone PWA", () => {
            mockMobileEnvironment({
                userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
                standalone: true
            });
            Object.defineProperty(navigator, "serviceWorker", {
                configurable: true,
                value: {
                    register: jest.fn(),
                    addEventListener: jest.fn(),
                    ready: Promise.resolve({})
                }
            });
            window.PushManager = function () {};
            window.Notification = { permission: "default", requestPermission: jest.fn() };

            clientModule.pushNotificationsApi.applyEnvironmentVisibility();

            expect(document.getElementById("mobile-push-menu-section").classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("mobile-push-install-hint").classList.contains("hidden-btn")).toBe(true);
            expect(document.getElementById("mobile-push-toggle-btn").classList.contains("hidden-btn")).toBe(false);
            expect(document.getElementById("mobile-push-banner").classList.contains("hidden-btn")).toBe(false);
        });

        test("Overdue Check-In modal supports Completed, Snooze, and Reschedule actions", async () => {
            const taskHolder = document.getElementById("task-holder-div");
            const art1 = clientModule.createTaskArticleElement({
                id: 91,
                title: "First Overdue",
                description: "Old item",
                priority: "Medium",
                deadline: "2026-12-01",
                start_time: "09:00",
                duration: "1",
                colour: "#4285f4"
            });
            const art2 = clientModule.createTaskArticleElement({
                id: 92,
                title: "Focused Overdue",
                description: "Needs check-in",
                priority: "High",
                deadline: "2026-12-02",
                start_time: "14:00",
                duration: "1",
                colour: "#d50000"
            });
            taskHolder.appendChild(art1);
            taskHolder.appendChild(art2);

            global.fetch = jest.fn(async (url) => {
                if (url === "/api/push/overdue-tasks") {
                    return {
                        ok: true,
                        json: async () => ({
                            tasks: [
                                {
                                    id: 91,
                                    title: "First Overdue",
                                    description: "Old item",
                                    priority: "Medium",
                                    deadline: "2026-12-01",
                                    start_time: "09:00",
                                    duration: "1",
                                    colour: "#4285f4"
                                },
                                {
                                    id: 92,
                                    title: "Focused Overdue",
                                    description: "Needs check-in",
                                    priority: "High",
                                    deadline: "2026-12-02",
                                    start_time: "14:00",
                                    duration: "1",
                                    colour: "#d50000"
                                }
                            ]
                        })
                    };
                }
                if (url === "/api/get-tasks") {
                    return {
                        ok: true,
                        json: async () => [
                            {
                                id: 91,
                                title: "First Overdue",
                                description: "Old item",
                                priority: "Medium",
                                deadline: "2026-12-01",
                                start_time: "09:00",
                                duration: "1",
                                colour: "#4285f4"
                            }
                        ]
                    };
                }
                return { ok: true, json: async () => ({ success: true }) };
            });

            await clientModule.pushNotificationsApi.openOverdueCheckinModal(92);

            const backdrop = document.getElementById("overdue-checkin-backdrop");
            expect(backdrop.classList.contains("open")).toBe(true);

            const cards = document.querySelectorAll("#overdue-checkin-list .checkin-task-card");
            expect(cards).toHaveLength(2);
            expect(cards[0].dataset.taskId).toBe("92");
            expect(cards[0].classList.contains("is-focused-checkin")).toBe(true);

            // Click Completed on task 92
            cards[0].querySelector(".checkin-complete-btn").click();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
            expect(global.fetch).toHaveBeenCalledWith("/api/complete-task/92", { method: "DELETE" });

            // Click Not yet (24h) on task 91 -> snoozes task
            const card91 = document.querySelector('#overdue-checkin-list .checkin-task-card[data-task-id="91"]');
            card91.querySelector(".checkin-snooze-btn").click();
            await Promise.resolve();
            await Promise.resolve();
            expect(global.fetch).toHaveBeenCalledWith("/api/push/tasks/91/snooze", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ hours: 24 })
            });

            // Re-open check-in modal and click Reschedule on task 91 -> closes modal and enters edit mode on article 91
            await clientModule.pushNotificationsApi.openOverdueCheckinModal();
            const remainingCard = document.querySelector('#overdue-checkin-list .checkin-task-card[data-task-id="91"]');
            remainingCard.querySelector(".checkin-reschedule-btn").click();
            expect(backdrop.classList.contains("open")).toBe(false);
            const updatedArt1 = document.querySelector('#task-holder-div .task-article[data-task-id="91"]');
            expect(updatedArt1.classList.contains("is-editing")).toBe(true);
        });
    });
});

