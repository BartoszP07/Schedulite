// Load environment variables before importing submodules that read process.env
require("dotenv").config();

const express = require("express");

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

const tasksRouter = require("./routes/tasks");
const dayTasksRouter = require("./routes/dayTasks");
const googleRouter = require("./routes/google");

// Initialise SQLite schema and kick off saved OAuth + auto-sync setup
initDatabase({
    onGoogleTokensReady: () => loadSavedTokensFromDb(syncAllUnsyncedTasks),
    onAutoSyncSettingLoaded: (intervalMins) => updateAutoSyncTimer(intervalMins)
});

// Create Express app and mount middleware + route modules
const app = express();
app.use(express.static("client"));
app.use(express.json());

app.use(tasksRouter);
app.use(dayTasksRouter);
app.use(googleRouter);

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
    emailCategoriesCache
};
