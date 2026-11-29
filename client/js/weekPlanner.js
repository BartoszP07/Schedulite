(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.weekPlanner = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    const DEFAULT_RULES_FALLBACK = [
        "- School work, coursework, labs, and revision: schedule at Bill Bryson Library.",
        "- Software Engineering school work (e.g. COMP2281 / Software Engineering project): schedule at home.",
        "- Gym: 1 hour sessions (3-4x per week), off-peak only. Prefer arriving around 21:00-22:00 (arrival time, not leave time), or early morning (06:30-08:00) if late evening is busy.",
        "- Practical weekly routines: fit in grocery shopping (~1 hr, off-peak) and light meal prep / life admin around university lectures.",
        "- Leave at least 15-30 minutes travel/buffer between lectures, library, home, and gym, and never double-book over existing Google Calendar events."
    ].join("\n");

    function formatShortDate(isoDate) {
        if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || "";
        const [year, month, day] = isoDate.split("-").map(Number);
        const dateObj = new Date(year, month - 1, day);
        return dateObj.toLocaleDateString("en-GB", {
            weekday: "short",
            day: "numeric",
            month: "short"
        });
    }

    function computeLocalWeekRange(weekMode = "coming", nowDate = new Date()) {
        const today = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
        const dayOfWeek = today.getDay();

        const toIso = (d) => {
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, "0");
            const day = String(d.getDate()).padStart(2, "0");
            return `${y}-${m}-${day}`;
        };

        const addDays = (d, n) => {
            const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
            copy.setDate(copy.getDate() + n);
            return copy;
        };

        let startObj;
        let endObj;

        if (weekMode === "current") {
            const offsetToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
            startObj = addDays(today, offsetToMonday);
            endObj = addDays(startObj, 6);
        } else if (weekMode === "next7") {
            startObj = today;
            endObj = addDays(today, 6);
        } else {
            const daysUntilNextMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
            startObj = addDays(today, daysUntilNextMonday);
            endObj = addDays(startObj, 6);
        }

        return {
            startDate: toIso(startObj),
            endDate: toIso(endObj)
        };
    }

    function initWeekPlanner({ utils, onPlanApplied }) {
        const { isTestEnv } = utils;

        const weekSelect = document.getElementById("planner-week-select");
        const dateRangeEl = document.getElementById("planner-date-range");
        const autoBadgeEl = document.getElementById("planner-auto-badge");
        const autoEnabledInput = document.getElementById("planner-auto-enabled");
        const autoDaySelect = document.getElementById("planner-auto-day");
        const autoTimeInput = document.getElementById("planner-auto-time");
        const autoNextRunEl = document.getElementById("planner-auto-next-run");
        const extraInput = document.getElementById("planner-extra-input");
        const rescheduleBtn = document.getElementById("reschedule-week-btn");
        const clearPlanBtn = document.getElementById("clear-week-plan-btn");
        const toggleRulesBtn = document.getElementById("toggle-planner-rules-btn");
        const rulesPanel = document.getElementById("planner-rules-panel");
        const preferencesInput = document.getElementById("planner-preferences-inp");
        const saveRulesBtn = document.getElementById("save-planner-rules-btn");
        const resetRulesBtn = document.getElementById("reset-planner-rules-btn");
        const statusBar = document.getElementById("planner-status-bar");

        const DAY_SHORT_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        const DAY_FULL_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

        let cachedWindows = null;
        let isBusy = false;

        function updateAutoPlanUI(autoPlan) {
            const enabled = autoPlan ? Boolean(autoPlan.enabled) : Boolean(autoEnabledInput?.checked);
            const dayIdx = autoPlan && Number.isInteger(Number(autoPlan.dayOfWeek))
                ? Number(autoPlan.dayOfWeek)
                : Number(autoDaySelect?.value ?? 0);
            const timeStr = (autoPlan && autoPlan.time) || autoTimeInput?.value || "20:00";

            if (autoEnabledInput && autoPlan) {
                autoEnabledInput.checked = enabled;
            }
            if (autoDaySelect && autoPlan) {
                autoDaySelect.value = String(dayIdx);
            }
            if (autoTimeInput && autoPlan) {
                autoTimeInput.value = timeStr;
            }
            if (autoDaySelect) {
                autoDaySelect.disabled = !enabled;
            }
            if (autoTimeInput) {
                autoTimeInput.disabled = !enabled;
            }

            if (autoBadgeEl) {
                autoBadgeEl.classList.toggle("auto-disabled", !enabled);
                autoBadgeEl.textContent = enabled
                    ? `Auto: ${DAY_SHORT_NAMES[dayIdx] || "Sun"} ${timeStr}`
                    : "Auto: Off";
            }

            if (autoNextRunEl) {
                if (!enabled) {
                    autoNextRunEl.textContent = "Automatic weekly scheduling is off.";
                } else {
                    const dayName = DAY_FULL_NAMES[dayIdx] || "Sunday";
                    let text = `Runs every ${dayName} at ${timeStr} for the coming week.`;
                    if (autoPlan && autoPlan.lastAutoRunAt) {
                        const lastDate = new Date(autoPlan.lastAutoRunAt);
                        if (!Number.isNaN(lastDate.getTime())) {
                            text += ` Last ran: ${lastDate.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${lastDate.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`;
                        }
                    }
                    autoNextRunEl.textContent = text;
                }
            }
        }

        function setStatus(message, tone = "info") {
            if (!statusBar) return;
            if (!message) {
                statusBar.textContent = "";
                statusBar.className = "planner-status-bar hidden-btn";
                return;
            }
            statusBar.textContent = message;
            statusBar.className = `planner-status-bar status-${tone}`;
        }

        function updateDateRangeLabel() {
            if (!dateRangeEl) return;
            const mode = weekSelect ? weekSelect.value : "coming";
            const windowInfo = cachedWindows && cachedWindows[mode]
                ? cachedWindows[mode]
                : computeLocalWeekRange(mode);

            dateRangeEl.textContent = `${formatShortDate(windowInfo.startDate)} – ${formatShortDate(windowInfo.endDate)}`;
        }

        async function loadPlannerPreferences() {
            try {
                const res = await fetch("/api/planner/preferences");
                if (!res.ok) return;
                const data = await res.json();

                if (preferencesInput && typeof data.preferences === "string") {
                    preferencesInput.value = data.preferences;
                }
                if (data.autoPlan) {
                    updateAutoPlanUI(data.autoPlan);
                }
                if (data.windows) {
                    cachedWindows = data.windows;
                }
                updateDateRangeLabel();
            } catch (err) {
                console.error("Error loading planner preferences:", err);
            }
        }

        async function savePlannerRules() {
            if (!preferencesInput || !saveRulesBtn) return;
            const originalText = saveRulesBtn.textContent;
            saveRulesBtn.textContent = "Saving...";
            saveRulesBtn.disabled = true;

            try {
                const autoPlanPayload = {
                    enabled: autoEnabledInput ? autoEnabledInput.checked : true,
                    dayOfWeek: autoDaySelect ? Number(autoDaySelect.value) : 0,
                    time: autoTimeInput ? autoTimeInput.value : "20:00"
                };
                const res = await fetch("/api/planner/preferences", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        preferences: preferencesInput.value,
                        autoPlan: autoPlanPayload
                    })
                });
                const data = await res.json();

                if (!res.ok || !data.success) {
                    setStatus(data.error || "Could not save scheduling rules.", "error");
                    saveRulesBtn.textContent = "Error";
                } else {
                    preferencesInput.value = data.preferences;
                    if (data.autoPlan) {
                        updateAutoPlanUI(data.autoPlan);
                    }
                    saveRulesBtn.textContent = "Saved";
                    setStatus("Scheduling rules and auto-plan schedule saved.", "success");
                }
            } catch (err) {
                console.error("Error saving planner rules:", err);
                setStatus("Network error while saving scheduling rules.", "error");
                saveRulesBtn.textContent = "Error";
            } finally {
                setTimeout(() => {
                    saveRulesBtn.textContent = originalText;
                    saveRulesBtn.disabled = false;
                }, 1200);
            }
        }

        async function handleRescheduleWeek() {
            if (isBusy || !rescheduleBtn) return;

            isBusy = true;
            const originalText = rescheduleBtn.textContent;
            rescheduleBtn.textContent = "Planning week...";
            rescheduleBtn.classList.add("is-planning");
            rescheduleBtn.disabled = true;

            const weekMode = weekSelect ? weekSelect.value : "coming";
            const customInstructions = extraInput ? extraInput.value.trim() : "";
            const preferences = preferencesInput && preferencesInput.value.trim()
                ? preferencesInput.value.trim()
                : undefined;

            setStatus("Reading Google Calendar and building your week plan...", "info");

            try {
                const res = await fetch("/api/planner/schedule", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ weekMode, customInstructions, preferences })
                });
                const data = await res.json();

                if (!res.ok || !data.success) {
                    if (data.needsReauth) {
                        const reauthBtn = document.getElementById("google-reauth-btn");
                        if (reauthBtn) {
                            reauthBtn.classList.remove("hidden-btn");
                            reauthBtn.classList.add("needs-attention");
                            reauthBtn.textContent = "Enable All Calendars";
                        }
                        const headerStatusDot = document.getElementById("header-status-dot");
                        if (headerStatusDot) {
                            headerStatusDot.classList.remove("status-connected", "status-expired");
                            headerStatusDot.classList.add("status-attention");
                        }
                        const headerMenuBtn = document.getElementById("header-menu-btn");
                        if (headerMenuBtn) {
                            headerMenuBtn.classList.add("needs-attention");
                        }
                        setStatus(data.reason || "Please open the Menu and click 'Enable All Calendars' so Schedulite can read all of your Google Calendars.", "warning");
                    } else {
                        setStatus(data.reason || data.error || "Failed to generate weekly plan.", "error");
                    }
                    return;
                }

                const parts = [];
                parts.push(`Planned ${data.createdCount} block${data.createdCount === 1 ? "" : "s"}`);
                if (data.calendarConnected) {
                    const calCount = Number(data.calendarsChecked) || 1;
                    const calLabel = calCount === 1 ? "1 calendar" : `${calCount} calendars`;
                    parts.push(`around ${data.fixedEventsCount} event${data.fixedEventsCount === 1 ? "" : "s"} across ${calLabel}`);
                } else {
                    parts.push("(Google Calendar not connected — used local tasks only)");
                }
                if (data.replacedCount > 0) {
                    parts.push(`replaced ${data.replacedCount} previous planned block${data.replacedCount === 1 ? "" : "s"}`);
                }

                const summarySuffix = data.summary ? ` — ${data.summary}` : "";
                const tone = data.calendarConnected ? "success" : "warning";
                setStatus(`${parts.join(" ")}${summarySuffix}`, tone);

                if (typeof onPlanApplied === "function") {
                    await onPlanApplied();
                }
            } catch (err) {
                console.error("Error rescheduling week:", err);
                setStatus("Network error: could not reach server to plan the week.", "error");
            } finally {
                isBusy = false;
                rescheduleBtn.textContent = originalText;
                rescheduleBtn.classList.remove("is-planning");
                rescheduleBtn.disabled = false;
            }
        }

        async function handleClearWeekPlan() {
            if (isBusy || !clearPlanBtn) return;

            const weekMode = weekSelect ? weekSelect.value : "coming";
            isBusy = true;
            const originalText = clearPlanBtn.textContent;
            clearPlanBtn.textContent = "Clearing...";
            clearPlanBtn.disabled = true;

            try {
                const res = await fetch(`/api/planner/clear?weekMode=${encodeURIComponent(weekMode)}`, {
                    method: "DELETE"
                });
                const data = await res.json();

                if (!res.ok || !data.success) {
                    setStatus(data.error || "Failed to clear planned blocks.", "error");
                    return;
                }

                if (data.removedCount > 0) {
                    setStatus(`Removed ${data.removedCount} planned block${data.removedCount === 1 ? "" : "s"} for this week.`, "info");
                    if (typeof onPlanApplied === "function") {
                        await onPlanApplied();
                    }
                } else {
                    setStatus("No auto-planned blocks to clear in the selected week.", "info");
                }
            } catch (err) {
                console.error("Error clearing week plan:", err);
                setStatus("Network error while clearing planned blocks.", "error");
            } finally {
                isBusy = false;
                clearPlanBtn.textContent = originalText;
                clearPlanBtn.disabled = false;
            }
        }

        function toggleRulesPanel() {
            if (!rulesPanel || !toggleRulesBtn) return;
            const isHidden = rulesPanel.classList.toggle("hidden-btn");
            toggleRulesBtn.setAttribute("aria-expanded", String(!isHidden));
        }

        if (weekSelect) {
            weekSelect.addEventListener("change", updateDateRangeLabel);
        }

        if (autoEnabledInput) {
            autoEnabledInput.addEventListener("change", () => updateAutoPlanUI());
        }
        if (autoDaySelect) {
            autoDaySelect.addEventListener("change", () => updateAutoPlanUI());
        }
        if (autoTimeInput) {
            autoTimeInput.addEventListener("change", () => updateAutoPlanUI());
        }

        if (rescheduleBtn) {
            rescheduleBtn.addEventListener("click", handleRescheduleWeek);
        }

        if (clearPlanBtn) {
            clearPlanBtn.addEventListener("click", handleClearWeekPlan);
        }

        if (toggleRulesBtn) {
            toggleRulesBtn.addEventListener("click", toggleRulesPanel);
        }

        if (saveRulesBtn) {
            saveRulesBtn.addEventListener("click", savePlannerRules);
        }

        if (resetRulesBtn) {
            resetRulesBtn.addEventListener("click", () => {
                if (preferencesInput) {
                    preferencesInput.value = DEFAULT_RULES_FALLBACK;
                }
                setStatus("Reset rules to defaults. Click Save Rules or Reschedule Week to apply.", "info");
            });
        }

        updateDateRangeLabel();
        updateAutoPlanUI();
        if (!isTestEnv) {
            loadPlannerPreferences();
        } else if (preferencesInput && !preferencesInput.value) {
            preferencesInput.value = DEFAULT_RULES_FALLBACK;
        }

        return {
            formatShortDate,
            computeLocalWeekRange,
            updateDateRangeLabel,
            toggleRulesPanel,
            handleRescheduleWeek,
            handleClearWeekPlan,
            savePlannerRules,
            setStatus
        };
    }

    return { initWeekPlanner };
});
