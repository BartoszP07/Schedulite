(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.utils = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    const isTestEnv = typeof process !== "undefined" && process.env && process.env.NODE_ENV === "test";

    // Preset task colours (based on Google Calendar's palette so synced events match)
    const DEFAULT_TASK_COLOUR = "#4285f4";
    const TASK_COLOUR_PRESETS = [
        { name: "Blue", hex: "#4285f4" },
        { name: "Lavender", hex: "#7986cb" },
        { name: "Grape", hex: "#8e24aa" },
        { name: "Flamingo", hex: "#e67c73" },
        { name: "Tomato", hex: "#d50000" },
        { name: "Tangerine", hex: "#f4511e" },
        { name: "Banana", hex: "#f6bf26" },
        { name: "Sage", hex: "#33b679" },
        { name: "Basil", hex: "#0b8043" },
        { name: "Graphite", hex: "#616161" }
    ];

    function getLocalDateString(dateObj = new Date()) {
        const year = dateObj.getFullYear();
        const month = String(dateObj.getMonth() + 1).padStart(2, "0");
        const day = String(dateObj.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    function getDeadlineBadgeInfo(deadlineStr, startTimeStr, durationHours) {
        if (!deadlineStr || !/^\d{4}-\d{2}-\d{2}$/.test(deadlineStr)) return null;

        const now = new Date();
        const todayStr = getLocalDateString(now);

        const tomorrow = new Date(now);
        tomorrow.setDate(now.getDate() + 1);
        const tomorrowStr = getLocalDateString(tomorrow);

        // Check exact start + duration window first (also handles tasks that cross midnight)
        if (startTimeStr && /^\d{2}:\d{2}$/.test(startTimeStr)) {
            const taskStart = new Date(`${deadlineStr}T${startTimeStr}:00`);
            if (!Number.isNaN(taskStart.getTime())) {
                const parsedDuration = parseFloat(durationHours);
                const durationMs = !Number.isNaN(parsedDuration) && parsedDuration > 0
                    ? parsedDuration * 60 * 60 * 1000
                    : 0;
                const taskEnd = new Date(taskStart.getTime() + durationMs);

                if (durationMs > 0 && now >= taskStart && now < taskEnd) {
                    return { text: "In Progress", className: "in-progress-badge" };
                }
                if (now >= taskEnd) {
                    return { text: "Overdue", className: "overdue-badge" };
                }
            }
        }

        if (deadlineStr < todayStr) {
            return { text: "Overdue", className: "overdue-badge" };
        }

        if (deadlineStr === todayStr) {
            return { text: "Due Today", className: "today-badge" };
        }

        if (deadlineStr === tomorrowStr) {
            return { text: "Tomorrow", className: "tomorrow-badge" };
        }

        // Calculate countdown in days from local midnight today to local midnight of deadline
        const todayMidnight = new Date(`${todayStr}T00:00:00`);
        const deadlineMidnight = new Date(`${deadlineStr}T00:00:00`);
        const diffDays = Math.round((deadlineMidnight - todayMidnight) / (1000 * 60 * 60 * 24));

        if (diffDays > 1) {
            return { text: `${diffDays} days left`, className: "countdown-badge" };
        }

        return null;
    }

    function getPriorityClass(priority) {
        const normalized = (priority || "Low").toLowerCase();
        if (normalized === "high") return "high-priority";
        if (normalized === "medium") return "medium-priority";
        return "low-priority";
    }

    function getPriorityWeight(priority) {
        const normalized = (priority || "Low").toLowerCase();
        if (normalized === "high") return 3;
        if (normalized === "medium") return 2;
        return 1;
    }

    function formatTimeWindow(startTime, durationHours) {
        if (!startTime || !/^\d{2}:\d{2}$/.test(startTime)) {
            return "--:--";
        }
        const [hoursStr, minsStr] = startTime.split(":");
        const startTotalMins = parseInt(hoursStr, 10) * 60 + parseInt(minsStr, 10);
        const durMins = Math.round((parseFloat(durationHours) || 0) * 60);
        if (durMins <= 0) {
            return startTime;
        }
        const endTotalMins = (startTotalMins + durMins) % (24 * 60);
        const endHours = String(Math.floor(endTotalMins / 60)).padStart(2, "0");
        const endMins = String(endTotalMins % 60).padStart(2, "0");
        return `${startTime} – ${endHours}:${endMins}`;
    }

    function getTaskTimestamp(data) {
        if (!data.deadline) return Number.POSITIVE_INFINITY;
        const timePart = data.start_time && /^\d{2}:\d{2}$/.test(data.start_time) ? data.start_time : "23:59";
        const parsed = Date.parse(`${data.deadline}T${timePart}:00`);
        return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
    }

    // Renders preset swatch buttons into `container`, storing the selection in `hiddenInput`
    function buildColourSwatches(container, hiddenInput, onChange, options = {}) {
        if (!container || !hiddenInput) return;
        container.querySelectorAll(".colour-swatch").forEach((el) => el.remove());

        const sync = () => {
            const current = (hiddenInput.value || "").toLowerCase();
            container.querySelectorAll(".colour-swatch").forEach((btn) => {
                const selected = btn.dataset.colour === current;
                btn.classList.toggle("selected", selected);
                btn.setAttribute("aria-checked", String(selected));
            });
        };

        const presets = options.includeNone
            ? [{ name: "No colour", hex: "" }, ...TASK_COLOUR_PRESETS]
            : TASK_COLOUR_PRESETS;

        presets.forEach(({ name, hex }) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = hex ? "colour-swatch" : "colour-swatch no-colour";
            btn.dataset.colour = hex;
            if (hex) btn.style.backgroundColor = hex;
            btn.title = name;
            btn.setAttribute("role", "radio");
            btn.setAttribute("aria-label", name);
            btn.addEventListener("click", () => {
                hiddenInput.value = hex;
                sync();
                hiddenInput.dispatchEvent(new Event("input", { bubbles: true }));
                if (onChange) onChange(hex);
            });
            container.appendChild(btn);
        });

        hiddenInput._syncSwatches = sync;
        sync();
    }

    function createFieldWrapper(labelText, inputElement) {
        const wrapper = document.createElement("div");
        wrapper.className = "edit-field-wrapper";

        const label = document.createElement("span");
        label.className = "edit-field-label";
        label.textContent = labelText;

        wrapper.appendChild(label);
        wrapper.appendChild(inputElement);
        return wrapper;
    }

    return {
        isTestEnv,
        DEFAULT_TASK_COLOUR,
        TASK_COLOUR_PRESETS,
        getLocalDateString,
        getDeadlineBadgeInfo,
        getPriorityClass,
        getPriorityWeight,
        formatTimeWindow,
        getTaskTimestamp,
        buildColourSwatches,
        createFieldWrapper
    };
});
