const express = require("express");
const {
    getSavedPlannerPreferences,
    savePlannerPreferences,
    getAutoPlanSettings,
    saveAutoPlanSettings,
    computeNextAutoPlanRun,
    getWeekWindow,
    getIsPlanningInProgress,
    clearPlannedWeek,
    generateWeeklyPlan
} = require("../weekPlanner");

const router = express.Router();

router.get("/api/planner/preferences", async (req, res) => {
    try {
        const [preferences, autoSettings] = await Promise.all([
            getSavedPlannerPreferences(),
            getAutoPlanSettings()
        ]);
        const nextRunDate = computeNextAutoPlanRun(autoSettings);

        res.json({
            preferences,
            autoPlan: {
                ...autoSettings,
                nextRunIso: nextRunDate ? nextRunDate.toISOString() : null
            },
            isPlanning: getIsPlanningInProgress(),
            windows: {
                coming: getWeekWindow("coming"),
                current: getWeekWindow("current"),
                next7: getWeekWindow("next7")
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.put("/api/planner/preferences", async (req, res) => {
    try {
        const { preferences, autoPlan } = req.body || {};

        if (preferences === undefined && autoPlan === undefined) {
            return res.status(400).json({ error: "Preferences text or autoPlan settings required." });
        }

        const savedPreferences = typeof preferences === "string"
            ? await savePlannerPreferences(preferences)
            : await getSavedPlannerPreferences();

        let savedAutoSettings;
        if (autoPlan && typeof autoPlan === "object") {
            await saveAutoPlanSettings(autoPlan);
        }
        savedAutoSettings = await getAutoPlanSettings();
        const nextRunDate = computeNextAutoPlanRun(savedAutoSettings);

        res.json({
            success: true,
            preferences: savedPreferences,
            autoPlan: {
                ...savedAutoSettings,
                nextRunIso: nextRunDate ? nextRunDate.toISOString() : null
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post("/api/planner/schedule", async (req, res) => {
    try {
        const { weekMode, customInstructions, preferences } = req.body || {};
        const result = await generateWeeklyPlan({
            weekMode: weekMode || "coming",
            customInstructions: customInstructions || "",
            preferences: typeof preferences === "string" ? preferences : undefined
        });

        if (!result.success) {
            return res.status(400).json(result);
        }

        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, reason: err.message });
    }
});

router.delete("/api/planner/clear", async (req, res) => {
    try {
        const weekMode = req.query.weekMode || req.body?.weekMode || "coming";
        const result = await clearPlannedWeek(weekMode);
        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
