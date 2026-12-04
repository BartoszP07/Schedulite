// Load environment variables before importing submodules that read process.env
require("dotenv").config();

const express = require("express");
const path = require("path");

const {
    db,
    DEFAULT_EMAIL_CATEGORIES,
    emailCategoriesCache,
    refreshEmailCategoriesCache,
    initDatabase
} = require("./db");
const {
    oauth2Client,
    encryptTokens,
    decryptTokens,
    isGoogleAuthError,
    markGoogleTokenExpired,
    saveTokensToDb,
    verifyGoogleTokenHealth,
    loadSavedTokensFromDb
} = require("./googleAuth");
const {
    getGoogleCalendarColorId,
    buildCalendarEventResource,
    listGoogleCalendarEvents,
    syncAllUnsyncedTasks
} = require("./googleCalendar");
const {
    extractReferenceCodes,
    normalizeTaskTokens,
    findMatchingExistingTask,
    mergeTaskUpdate,
    formatExistingTasksForPrompt,
    applyEmailTaskDecision
} = require("./emailDeduplication");
const {
    decodeBase64Url,
    getHeader,
    extractTextFromParts,
    extractEmailContent,
    extractTaskFromEmail,
    syncRecentEmails,
    updateAutoSyncTimer
} = require("./emailSync");

const {
    getWeekWindow,
    buildFixedBusyIntervals,
    validateAndFilterPlannedBlocks,
    buildWeeklyPlannerPrompt,
    clearPlannedWeek,
    generateWeeklyPlan,
    getAutoPlanSettings,
    saveAutoPlanSettings,
    computeNextAutoPlanRun,
    shouldTriggerAutoPlan,
    checkAndRunAutoPlan,
    startAutoPlannerTimer
} = require("./weekPlanner");

const tasksRouter = require("./routes/tasks");
const dayTasksRouter = require("./routes/dayTasks");
const googleRouter = require("./routes/google");
const plannerRouter = require("./routes/planner");
const voiceRouter = require("./routes/voice");
const pushRouter = require("./routes/push");
const {
    VOICE_TOOLS,
    executeVoiceTool,
    handleVoiceTurn,
    getVoiceStatus
} = require("./voiceAssistant");
const {
    ensureVapidKeys,
    resetVapidCacheForTests,
    computeTaskEndDate,
    isTaskOverdue,
    isTaskEligibleForOverduePush,
    snoozeOverdueTask,
    buildOverdueNotificationPayload,
    checkAndSendOverdueNotifications,
    startOverdueNotificationWatcher
} = require("./pushNotifications");

// Initialise SQLite schema and kick off saved OAuth + auto-sync setup
initDatabase({
    onGoogleTokensReady: () => loadSavedTokensFromDb(syncAllUnsyncedTasks),
    onAutoSyncSettingLoaded: (intervalMins) => updateAutoSyncTimer(intervalMins),
    onPlannerSettingsReady: () => startAutoPlannerTimer(),
    onPushReady: () => startOverdueNotificationWatcher()
});

// Create Express app and mount middleware + route modules
const app = express();
app.use(express.static("client", {
    setHeaders: (res, filePath) => {
        const ext = path.extname(filePath).toLowerCase();
        if (ext === ".html" || ext === ".js" || ext === ".css") {
            res.setHeader("Cache-Control", "no-store");
        }
    }
}));
app.use(express.json());

app.use(tasksRouter);
app.use(dayTasksRouter);
app.use(googleRouter);
app.use(plannerRouter);
app.use(voiceRouter);
app.use(pushRouter);

const SERVER_PORT = process.env.SERVER_PORT;

// Open the server when run directly
if (require.main === module) {
    app.listen(SERVER_PORT, "127.0.0.1", () => {
        console.log(`Running server on: localhost:${SERVER_PORT}`);
    });
}

module.exports = {
    app,
    db,
    oauth2Client,
    encryptTokens,
    decryptTokens,
    getGoogleCalendarColorId,
    buildCalendarEventResource,
    listGoogleCalendarEvents,
    saveTokensToDb,
    isGoogleAuthError,
    markGoogleTokenExpired,
    verifyGoogleTokenHealth,
    decodeBase64Url,
    getHeader,
    extractTextFromParts,
    extractEmailContent,
    extractReferenceCodes,
    normalizeTaskTokens,
    findMatchingExistingTask,
    mergeTaskUpdate,
    formatExistingTasksForPrompt,
    applyEmailTaskDecision,
    extractTaskFromEmail,
    syncRecentEmails,
    DEFAULT_EMAIL_CATEGORIES,
    updateAutoSyncTimer,
    refreshEmailCategoriesCache,
    emailCategoriesCache,
    getWeekWindow,
    buildFixedBusyIntervals,
    validateAndFilterPlannedBlocks,
    buildWeeklyPlannerPrompt,
    clearPlannedWeek,
    generateWeeklyPlan,
    getAutoPlanSettings,
    saveAutoPlanSettings,
    computeNextAutoPlanRun,
    shouldTriggerAutoPlan,
    checkAndRunAutoPlan,
    VOICE_TOOLS,
    executeVoiceTool,
    handleVoiceTurn,
    getVoiceStatus,
    ensureVapidKeys,
    resetVapidCacheForTests,
    computeTaskEndDate,
    isTaskOverdue,
    isTaskEligibleForOverduePush,
    snoozeOverdueTask,
    buildOverdueNotificationPayload,
    checkAndSendOverdueNotifications
};
