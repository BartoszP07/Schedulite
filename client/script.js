// Schedulite Frontend Entry Point
// Loads feature submodules from client/js/ (CommonJS in Jest, window.ScheduliteModules in browser)

const isCommonJs = typeof module !== "undefined" && module.exports;
const browserModules = typeof window !== "undefined" ? (window.ScheduliteModules || {}) : {};

const utils = isCommonJs ? require("./js/utils") : browserModules.utils;
const { initDeleteFeedback } = isCommonJs ? require("./js/deleteFeedback") : browserModules.deleteFeedback;
const { initTasks } = isCommonJs ? require("./js/tasks") : browserModules.tasks;
const { initWeekPlanner } = isCommonJs ? require("./js/weekPlanner") : browserModules.weekPlanner;
const { initGoogleSync } = isCommonJs ? require("./js/googleSync") : browserModules.googleSync;
const { initDayTasks } = isCommonJs ? require("./js/dayTasks") : browserModules.dayTasks;
const { initTheme } = isCommonJs ? require("./js/theme") : browserModules.theme;
const { initVoiceAssistant } = isCommonJs ? require("./js/voiceAssistant") : browserModules.voiceAssistant;
const { initPushNotifications } = isCommonJs ? require("./js/pushNotifications") : browserModules.pushNotifications;

let googleSyncApi = null;
let tasksApi = null;
let pushNotificationsApi = null;

const deleteFeedbackApi = initDeleteFeedback({ utils });

tasksApi = initTasks({
    utils,
    deleteFeedback: deleteFeedbackApi,
    onTaskMutated: () => {
        if (googleSyncApi) {
            googleSyncApi.checkGoogleConnectionStatus();
        }
    },
    onTasksLoaded: (overdueCount) => {
        if (pushNotificationsApi) {
            pushNotificationsApi.syncAppBadge(overdueCount);
        }
    }
});

googleSyncApi = initGoogleSync({
    utils,
    onTasksSynced: () => tasksApi.loadTasksFromServer()
});

const weekPlannerApi = initWeekPlanner({
    utils,
    onPlanApplied: () => tasksApi.loadTasksFromServer()
});

const dayTasksApi = initDayTasks({
    utils,
    deleteFeedback: deleteFeedbackApi,
    onLeaveSchedulerTab: () => tasksApi.closeMobileTaskSheet()
});

const themeApi = initTheme();

const voiceAssistantApi = initVoiceAssistant({
    utils,
    onTasksMutated: () => tasksApi.loadTasksFromServer(),
    onDayTasksMutated: () => dayTasksApi.loadDayTasksFromServer()
});

pushNotificationsApi = initPushNotifications({
    utils,
    onTasksMutated: () => tasksApi.loadTasksFromServer(),
    onOpenSchedulerTab: () => dayTasksApi.switchAppTab("scheduler"),
    onRescheduleTask: (taskId) => tasksApi.openTaskEditorById(taskId)
});

if (isCommonJs) {
    module.exports = {
        openMobileTaskSheet: tasksApi.openMobileTaskSheet,
        closeMobileTaskSheet: tasksApi.closeMobileTaskSheet,
        getLocalDateString: utils.getLocalDateString,
        getDeadlineBadgeInfo: utils.getDeadlineBadgeInfo,
        updateTaskSummaryAndFilters: tasksApi.updateTaskSummaryAndFilters,
        getPriorityClass: utils.getPriorityClass,
        getPriorityWeight: utils.getPriorityWeight,
        formatTimeWindow: utils.formatTimeWindow,
        getTaskTimestamp: utils.getTaskTimestamp,
        sortScheduledTasks: tasksApi.sortScheduledTasks,
        extractTaskData: tasksApi.extractTaskData,
        renderTaskInfoView: tasksApi.renderTaskInfoView,
        createTaskArticleElement: tasksApi.createTaskArticleElement,
        enterTaskEditMode: tasksApi.enterTaskEditMode,
        saveTaskEdits: tasksApi.saveTaskEdits,
        cancelTaskEdits: tasksApi.cancelTaskEdits,
        getNewTaskValidation: tasksApi.getNewTaskValidation,
        updateScheduleButtonState: tasksApi.updateScheduleButtonState,
        handleCreateTask: tasksApi.handleCreateTask,
        handleDeleteTask: tasksApi.handleDeleteTask,
        deleteFeedbackApi,
        setGoogleButtonConnected: googleSyncApi.setGoogleButtonConnected,
        setGoogleButtonExpired: googleSyncApi.setGoogleButtonExpired,
        setGoogleButtonDisconnected: googleSyncApi.setGoogleButtonDisconnected,
        checkGoogleConnectionStatus: googleSyncApi.checkGoogleConnectionStatus,
        openHeaderMenu: googleSyncApi.openHeaderMenu,
        closeHeaderMenu: googleSyncApi.closeHeaderMenu,
        toggleHeaderMenu: googleSyncApi.toggleHeaderMenu,
        switchAppTab: dayTasksApi.switchAppTab,
        renderDayTasks: dayTasksApi.renderDayTasks,
        applyTheme: themeApi.applyTheme,
        toggleTheme: themeApi.toggleTheme,
        setDayTasksState: dayTasksApi.setDayTasksState,
        computeLocalWeekRange: weekPlannerApi.computeLocalWeekRange,
        toggleRulesPanel: weekPlannerApi.toggleRulesPanel,
        handleRescheduleWeek: weekPlannerApi.handleRescheduleWeek,
        voiceAssistantApi,
        pushNotificationsApi,
        openTaskEditorById: tasksApi.openTaskEditorById
    };
}
