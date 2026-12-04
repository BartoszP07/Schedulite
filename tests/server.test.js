process.env.NODE_ENV = "test";
const http = require("http");
const {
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
    decodeBase64Url,
    getHeader,
    extractEmailContent,
    extractReferenceCodes,
    normalizeTaskTokens,
    findMatchingExistingTask,
    mergeTaskUpdate,
    formatExistingTasksForPrompt,
    applyEmailTaskDecision,
    getWeekWindow,
    buildFixedBusyIntervals,
    validateAndFilterPlannedBlocks,
    clearPlannedWeek,
    generateWeeklyPlan,
    shouldTriggerAutoPlan,
    checkAndRunAutoPlan,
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
} = require("../server/server");

// Helper to make HTTP requests against the Express app without extra dependencies
function requestApp(server, method, path, body = null) {
    return new Promise((resolve, reject) => {
        const address = server.address();
        const payload = body ? JSON.stringify(body) : null;

        const req = http.request(
            {
                hostname: "127.0.0.1",
                port: address.port,
                path,
                method,
                headers: payload
                    ? {
                          "Content-Type": "application/json",
                          "Content-Length": Buffer.byteLength(payload)
                      }
                    : {}
            },
            (res) => {
                let raw = "";
                res.on("data", (chunk) => {
                    raw += chunk;
                });
                res.on("end", () => {
                    let parsed = raw;
                    try {
                        parsed = JSON.parse(raw);
                    } catch (_) {
                        // Keep raw string if not JSON
                    }
                    resolve({ status: res.statusCode, headers: res.headers, body: parsed });
                });
            }
        );

        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
    });
}

describe("Schedulite Server — Unit & API Tests", () => {
    let server;

    beforeAll((done) => {
        server = app.listen(0, () => done());
    });

    afterAll((done) => {
        server.close(() => {
            db.close(() => done());
        });
    });

    beforeEach((done) => {
        db.serialize(() => {
            db.run(`DELETE FROM tasks`);
            db.run(`DELETE FROM processed_emails`);
            db.run(`DELETE FROM push_subscriptions`);
            db.run(`DELETE FROM day_tasks`, () => done());
        });
    });

    describe("Token Encryption (AES-256-GCM)", () => {
        test("encrypts and decrypts OAuth tokens accurately", () => {
            const sampleTokens = {
                access_token: "ya29.sample_access_token",
                refresh_token: "1//sample_refresh_token",
                expiry_date: 1790000000000
            };

            const encrypted = encryptTokens(sampleTokens);
            expect(typeof encrypted).toBe("string");
            expect(encrypted.split(":")).toHaveLength(3);
            expect(encrypted).not.toContain("ya29.sample_access_token");

            const decrypted = decryptTokens(encrypted);
            expect(decrypted).toEqual(sampleTokens);
        });

        test("throws an error if encrypted token payload is tampered with", () => {
            const encrypted = encryptTokens({ access_token: "secret" });
            const parts = encrypted.split(":");
            // Flip a byte in the auth tag
            const tamperedTag = parts[1].slice(0, -2) + (parts[1].endsWith("00") ? "ff" : "00");
            const tampered = `${parts[0]}:${tamperedTag}:${parts[2]}`;

            expect(() => decryptTokens(tampered)).toThrow();
        });
    });

    describe("Google Calendar Event Helpers", () => {
        test("maps hex colours to the closest Google Calendar colorId", () => {
            // Red -> Tomato ("11")
            expect(getGoogleCalendarColorId("#ff0000", "Low")).toBe("11");
            // Green -> Basil ("10") or Sage ("2")
            expect(["2", "10"]).toContain(getGoogleCalendarColorId("#0b8043", "Low"));
            // Blue -> Peacock ("7") or Blueberry ("9")
            expect(["7", "9"]).toContain(getGoogleCalendarColorId("#039be5", "Low"));
        });

        test("falls back to priority colour when hex is invalid", () => {
            expect(getGoogleCalendarColorId("invalid", "High")).toBe("11");
            expect(getGoogleCalendarColorId("", "Medium")).toBe("5");
            expect(getGoogleCalendarColorId(null, "Low")).toBe("10");
        });

        test("builds a Google Calendar event resource with start_time + duration", () => {
            const task = {
                id: 42,
                title: "Revise Algorithms",
                description: "Practice dynamic programming",
                priority: "High",
                deadline: "2026-11-15",
                start_time: "14:00",
                duration: "2.5",
                colour: "#d50000"
            };

            const eventResource = buildCalendarEventResource(task);
            expect(eventResource.summary).toBe("Revise Algorithms");
            expect(eventResource.colorId).toBe("11");
            expect(eventResource.extendedProperties.private.scheduliteTaskId).toBe("42");

            const startMs = Date.parse(eventResource.start.dateTime);
            const endMs = Date.parse(eventResource.end.dateTime);
            expect(endMs - startMs).toBe(2.5 * 60 * 60 * 1000);
        });
    });

    describe("Tasks REST API Endpoints", () => {
        test("POST /api/save-task creates a task and GET /api/get-tasks returns it", async () => {
            const newTask = {
                title: "Write Jest Tests",
                description: "Add unit and integration tests",
                priority: "High",
                deadline: "2026-10-30",
                start_time: "10:30",
                duration: "2",
                colour: "#4285f4"
            };

            const saveRes = await requestApp(server, "POST", "/api/save-task", newTask);
            expect(saveRes.status).toBe(200);
            expect(saveRes.body.message).toBe("Task successfully saved");
            expect(typeof saveRes.body.taskId).toBe("number");

            const getRes = await requestApp(server, "GET", "/api/get-tasks");
            expect(getRes.status).toBe(200);
            expect(getRes.body).toHaveLength(1);
            expect(getRes.body[0]).toMatchObject({
                id: saveRes.body.taskId,
                ...newTask
            });
        });

        test("PUT /api/update-task/:id updates an existing task", async () => {
            const createRes = await requestApp(server, "POST", "/api/save-task", {
                title: "Initial Title",
                description: "Initial Desc",
                priority: "Low",
                deadline: "2026-10-28",
                start_time: "09:00",
                duration: "1",
                colour: "#33b679"
            });
            const taskId = createRes.body.taskId;

            const updatedPayload = {
                title: "Updated Title",
                description: "Updated Desc",
                priority: "High",
                deadline: "2026-10-29",
                start_time: "15:00",
                duration: "3.5",
                colour: "#d50000"
            };

            const updateRes = await requestApp(server, "PUT", `/api/update-task/${taskId}`, updatedPayload);
            expect(updateRes.status).toBe(200);
            expect(updateRes.body.message).toBe("Task successfully updated");

            const getRes = await requestApp(server, "GET", "/api/get-tasks");
            expect(getRes.body[0]).toMatchObject({
                id: taskId,
                ...updatedPayload
            });
        });

        test("PUT /api/update-task/:id returns 404 for non-existent task", async () => {
            const res = await requestApp(server, "PUT", "/api/update-task/99999", {
                title: "Missing",
                description: "Missing",
                priority: "Low",
                deadline: "2026-10-29",
                start_time: "10:00",
                duration: "1",
                colour: "#4285f4"
            });
            expect(res.status).toBe(404);
        });

        test("DELETE /api/complete-task/:id removes the task from SQLite", async () => {
            const createRes = await requestApp(server, "POST", "/api/save-task", {
                title: "Task to Complete",
                description: "Complete me",
                priority: "Medium",
                deadline: "2026-10-28",
                start_time: "11:00",
                duration: "1",
                colour: "#f6bf26"
            });

            const completeRes = await requestApp(server, "DELETE", `/api/complete-task/${createRes.body.taskId}`);
            expect(completeRes.status).toBe(200);

            const getRes = await requestApp(server, "GET", "/api/get-tasks");
            expect(getRes.body).toHaveLength(0);
        });

        test("DELETE /api/delete-task/:id removes the task and returns 404 if deleted again", async () => {
            const createRes = await requestApp(server, "POST", "/api/save-task", {
                title: "Task to Delete",
                description: "Delete me",
                priority: "Low",
                deadline: "2026-10-28",
                start_time: "12:00",
                duration: "2",
                colour: "#4285f4"
            });
            const taskId = createRes.body.taskId;

            const delRes = await requestApp(server, "DELETE", `/api/delete-task/${taskId}`);
            expect(delRes.status).toBe(200);
            expect(delRes.body.message).toBe("Task successfully deleted");

            const delAgainRes = await requestApp(server, "DELETE", `/api/delete-task/${taskId}`);
            expect(delAgainRes.status).toBe(404);
        });

        test("GET /api/auth/google/status returns connection and expiry status, and /api/auth/google?reauth=1 forces OAuth redirect", async () => {
            const res = await requestApp(server, "GET", "/api/auth/google/status");
            expect(res.status).toBe(200);
            expect(typeof res.body.connected).toBe("boolean");
            expect(typeof res.body.expired).toBe("boolean");

            // Simulate expired token state
            markGoogleTokenExpired();
            const expiredRes = await requestApp(server, "GET", "/api/auth/google/status");
            expect(expiredRes.status).toBe(200);
            expect(expiredRes.body.connected).toBe(false);
            expect(expiredRes.body.expired).toBe(true);

            // Simulate valid connected token and test forced re-authentication redirect
            saveTokensToDb({
                access_token: "ya29.valid_token",
                refresh_token: "1//valid_refresh",
                expiry_date: Date.now() + 3600 * 1000
            });
            const reauthRes = await requestApp(server, "GET", "/api/auth/google?reauth=1");
            expect(reauthRes.status).toBe(302);
            expect(reauthRes.headers.location).toContain("accounts.google.com");

            expect(isGoogleAuthError({ code: 401 })).toBe(true);
            expect(isGoogleAuthError({ message: "invalid_grant: Token has been expired or revoked." })).toBe(true);
            expect(isGoogleAuthError({ code: 404 })).toBe(false);
        });
    });

    describe("Day Tasks (Checklist Notepad) REST API Endpoints", () => {
        test("POST /api/day-tasks creates a daily task and GET /api/day-tasks returns it", async () => {
            const createRes = await requestApp(server, "POST", "/api/day-tasks", {
                title: "Buy milk",
                description: "Semi-skimmed"
            });
            expect(createRes.status).toBe(201);
            expect(createRes.body).toMatchObject({
                title: "Buy milk",
                description: "Semi-skimmed",
                completed: false
            });

            const listRes = await requestApp(server, "GET", "/api/day-tasks");
            expect(listRes.status).toBe(200);
            expect(listRes.body).toHaveLength(1);
            expect(listRes.body[0].title).toBe("Buy milk");
        });

        test("PATCH /api/day-tasks/:id/toggle toggles completed state and DELETE /api/day-tasks/completed clears ticked tasks", async () => {
            const t1 = await requestApp(server, "POST", "/api/day-tasks", { title: "Task 1" });
            const t2 = await requestApp(server, "POST", "/api/day-tasks", { title: "Task 2" });

            const toggleRes = await requestApp(server, "PATCH", `/api/day-tasks/${t1.body.id}/toggle`);
            expect(toggleRes.status).toBe(200);
            expect(toggleRes.body.completed).toBe(true);

            const clearRes = await requestApp(server, "DELETE", "/api/day-tasks/completed");
            expect(clearRes.status).toBe(200);
            expect(clearRes.body.deletedCount).toBe(1);

            const remainingRes = await requestApp(server, "GET", "/api/day-tasks");
            expect(remainingRes.body).toHaveLength(1);
            expect(remainingRes.body[0].id).toBe(t2.body.id);
        });

        test("PUT /api/day-tasks/:id updates a daily task and DELETE /api/day-tasks/:id removes it", async () => {
            const created = await requestApp(server, "POST", "/api/day-tasks", {
                title: "Draft report",
                description: "Section 1"
            });

            const updateRes = await requestApp(server, "PUT", `/api/day-tasks/${created.body.id}`, {
                title: "Finalise report",
                description: "Sections 1 & 2"
            });
            expect(updateRes.status).toBe(200);
            expect(updateRes.body.title).toBe("Finalise report");

            const delRes = await requestApp(server, "DELETE", `/api/day-tasks/${created.body.id}`);
            expect(delRes.status).toBe(200);

            const listRes = await requestApp(server, "GET", "/api/day-tasks");
            expect(listRes.body).toHaveLength(0);
        });

        test("PATCH /api/day-tasks/:id/pin pins a task to the top of the list", async () => {
            const t1 = await requestApp(server, "POST", "/api/day-tasks", { title: "First Task" });
            const t2 = await requestApp(server, "POST", "/api/day-tasks", { title: "Second Task" });

            // Pin the older task (t1) and verify it moves above t2
            const pinRes = await requestApp(server, "PATCH", `/api/day-tasks/${t1.body.id}/pin`);
            expect(pinRes.status).toBe(200);
            expect(pinRes.body.pinned).toBe(true);

            const listRes = await requestApp(server, "GET", "/api/day-tasks");
            expect(listRes.body.map((t) => t.id)).toEqual([t1.body.id, t2.body.id]);
        });
    });

    describe("Gmail & AI Email Parsing Utilities", () => {
        test("decodeBase64Url handles standard and URL-safe base64 strings", () => {
            const raw = "Hello, Bartosz! Testing Schedulite.";
            const base64Url = Buffer.from(raw).toString("base64url");
            expect(decodeBase64Url(base64Url)).toBe(raw);
            expect(decodeBase64Url("")).toBe("");
            expect(decodeBase64Url(null)).toBe("");
        });

        test("getHeader finds header values case-insensitively", () => {
            const headers = [
                { name: "Subject", value: "Amazon Order Dispatched" },
                { name: "From", value: "auto-confirm@amazon.co.uk" },
                { name: "Date", value: "Wed, 11 Nov 2026 12:00:00 GMT" }
            ];

            expect(getHeader(headers, "subject")).toBe("Amazon Order Dispatched");
            expect(getHeader(headers, "SUBJECT")).toBe("Amazon Order Dispatched");
            expect(getHeader(headers, "from")).toBe("auto-confirm@amazon.co.uk");
            expect(getHeader(headers, "Non-Existent")).toBe("");
        });

        test("extractEmailContent extracts plain text and strips HTML", () => {
            const plainPayload = {
                mimeType: "text/plain",
                body: { data: Buffer.from("Exam on Friday at 10:00").toString("base64url") }
            };
            expect(extractEmailContent(plainPayload)).toBe("Exam on Friday at 10:00");

            const htmlPayload = {
                mimeType: "text/html",
                body: { data: Buffer.from("<p>Your package will arrive <strong>tomorrow</strong>.</p>").toString("base64url") }
            };
            expect(extractEmailContent(htmlPayload)).toBe("Your package will arrive tomorrow.");

            const multipartPayload = {
                mimeType: "multipart/alternative",
                parts: [
                    {
                        mimeType: "text/plain",
                        body: { data: Buffer.from("Multipart plain text body").toString("base64url") }
                    }
                ]
            };
            expect(extractEmailContent(multipartPayload)).toBe("Multipart plain text body");
        });

        test("GET /api/gmail/status returns connection health and processed stats", async () => {
            const res = await requestApp(server, "GET", "/api/gmail/status");
            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty("connected");
            expect(res.body).toHaveProperty("expired");
            expect(res.body).toHaveProperty("hasGmailScope");
            expect(res.body).toHaveProperty("isSyncing", false);
            expect(res.body).toHaveProperty("stats");
        });

        test("POST /api/gmail/sync returns disconnected status when Google OAuth is not connected", async () => {
            markGoogleTokenExpired();
            const res = await requestApp(server, "POST", "/api/gmail/sync", { daysBack: 3 });
            expect(res.status).toBe(200);
            expect(res.body.success).toBe(false);
            expect(res.body.reason).toMatch(/not connected/i);
        });

        test("GET /api/gmail/processed returns recent processed emails list", async () => {
            const res = await requestApp(server, "GET", "/api/gmail/processed");
            expect(res.status).toBe(200);
            expect(Array.isArray(res.body)).toBe(true);
        });

        test("GET /api/email-categories returns seeded categories and default autoSyncInterval", async () => {
            const res = await requestApp(server, "GET", "/api/email-categories");
            expect(res.status).toBe(200);
            expect(Array.isArray(res.body.categories)).toBe(true);
            expect(res.body.categories.length).toBeGreaterThanOrEqual(5);
            expect(typeof res.body.autoSyncInterval).toBe("number");
        });

        test("PUT /api/email-categories updates category colours and autoSyncInterval", async () => {
            const updatePayload = {
                categories: [
                    { category_key: "deliveries", colour: "#f6bf26" } // Switch deliveries to Banana
                ],
                autoSyncInterval: 30
            };
            const putRes = await requestApp(server, "PUT", "/api/email-categories", updatePayload);
            expect(putRes.status).toBe(200);
            expect(putRes.body.success).toBe(true);
            expect(putRes.body.autoSyncInterval).toBe(30);

            const deliveryCat = putRes.body.categories.find((c) => c.category_key === "deliveries");
            expect(deliveryCat).toBeDefined();
            expect(deliveryCat.colour).toBe("#f6bf26");
        });

        test("POST, DELETE, replace PUT, and reset endpoints manage custom colour mapping rules", async () => {
            // Add a custom rule
            const postRes = await requestApp(server, "POST", "/api/email-categories", {
                label: "Gym & Fitness",
                description: "Gym classes, PT sessions, sports bookings",
                colour: "#0b8043"
            });
            expect(postRes.status).toBe(201);
            expect(postRes.body.success).toBe(true);
            expect(postRes.body.category.category_key).toBe("gym_fitness");
            expect(postRes.body.categories.some((c) => c.category_key === "gym_fitness")).toBe(true);

            // Delete that rule
            const delRes = await requestApp(server, "DELETE", "/api/email-categories/gym_fitness");
            expect(delRes.status).toBe(200);
            expect(delRes.body.success).toBe(true);
            expect(delRes.body.categories.some((c) => c.category_key === "gym_fitness")).toBe(false);

            // Deleting non-existent rule returns 404
            const delMissing = await requestApp(server, "DELETE", "/api/email-categories/does_not_exist");
            expect(delMissing.status).toBe(404);

            // Replace full set of rules via PUT with replace: true
            const replaceRes = await requestApp(server, "PUT", "/api/email-categories", {
                replace: true,
                categories: [
                    { category_key: "deadlines", label: "Uni Deadlines", description: "Coursework & exams", colour: "#d50000" },
                    { category_key: "", label: "Travel & Flights", description: "Trains, flights, hotels", colour: "#f4511e" }
                ],
                autoSyncInterval: 60
            });
            expect(replaceRes.status).toBe(200);
            expect(replaceRes.body.categories).toHaveLength(2);
            expect(replaceRes.body.categories[0].label).toBe("Uni Deadlines");
            expect(replaceRes.body.categories[1].category_key).toBe("travel_flights");
            expect(replaceRes.body.categories[1].colour).toBe("#f4511e");

            // Validation rejects empty rule name when replacing
            const invalidRes = await requestApp(server, "PUT", "/api/email-categories", {
                replace: true,
                categories: [{ label: "   ", description: "", colour: "#4285f4" }]
            });
            expect(invalidRes.status).toBe(400);

            // Reset restores default 5 categories
            const resetRes = await requestApp(server, "POST", "/api/email-categories/reset");
            expect(resetRes.status).toBe(200);
            expect(resetRes.body.categories).toHaveLength(5);
            expect(resetRes.body.categories.some((c) => c.category_key === "deadlines")).toBe(true);
        });
    });

    describe("Email Deduplication & Update Handling", () => {
        test("extractReferenceCodes finds order/tracking IDs and ignores dates", () => {
            const codes = extractReferenceCodes("Order 204-1234567-8901234 dispatched on 2026-11-29 via DPD15509876");
            expect(codes.has("20412345678901234")).toBe(true);
            expect(codes.has("DPD15509876")).toBe(true);
            expect(codes.has("20261129")).toBe(false);
        });

        test("findMatchingExistingTask matches repeat delivery updates without falsely merging distinct deliveries", () => {
            const existing = [
                {
                    id: 1,
                    title: "DPD: Mechanical Keyboard Delivery",
                    description: "Tracking DPD15509876",
                    deadline: "2026-11-30",
                    start_time: "09:00"
                },
                {
                    id: 2,
                    title: "Amazon: USB-C Cable Delivery",
                    description: "Order 204-9999999-1111111",
                    deadline: "2026-11-30",
                    start_time: "09:00"
                }
            ];

            // Same tracking number even if rescheduled to next day -> matches Task 1
            const rescheduled = findMatchingExistingTask(
                {
                    title: "DPD Parcel Rescheduled",
                    description: "New delivery date for DPD15509876",
                    deadline: "2026-12-01",
                    start_time: "14:00"
                },
                existing
            );
            expect(rescheduled?.id).toBe(1);

            // Same day, same item with different wording -> matches Task 1
            const outForDelivery = findMatchingExistingTask(
                {
                    title: "DPD Mechanical Keyboard Out for Delivery",
                    description: "Driver arriving 14:00-15:00",
                    deadline: "2026-11-30",
                    start_time: "14:00"
                },
                existing
            );
            expect(outForDelivery?.id).toBe(1);

            // Different courier on the same day -> does NOT match
            const evriDelivery = findMatchingExistingTask(
                {
                    title: "Evri Parcel Delivery",
                    description: "Arriving today",
                    deadline: "2026-11-30",
                    start_time: "09:00"
                },
                existing
            );
            expect(evriDelivery).toBeNull();

            // Different Amazon item on the same day -> does NOT match
            const anotherAmazonItem = findMatchingExistingTask(
                {
                    title: "Amazon: Desk Lamp Delivery",
                    description: "Order 204-2222222-3333333",
                    deadline: "2026-11-30",
                    start_time: "09:00"
                },
                existing
            );
            expect(anotherAmazonItem).toBeNull();
        });

        test("mergeTaskUpdate preserves specific start_time when fallback update has default 09:00", () => {
            const existing = {
                id: 10,
                title: "DPD: Mechanical Keyboard Delivery",
                description: "Tracking DPD15509876",
                priority: "Low",
                deadline: "2026-11-30",
                start_time: "14:30",
                duration: "1",
                colour: "#33b679"
            };

            const { merged, hasChanges } = mergeTaskUpdate(
                existing,
                {
                    title: "DPD Delivery",
                    description: "Tracking DPD15509876",
                    priority: "Low",
                    deadline: "2026-11-30",
                    start_time: "09:00",
                    duration: "1",
                    colour: "#33b679"
                },
                false
            );

            expect(merged.start_time).toBe("14:30");
            expect(merged.title).toBe("DPD: Mechanical Keyboard Delivery");
            expect(hasChanges).toBe(false);
        });

        test("applyEmailTaskDecision updates existing task instead of creating duplicates across repeat emails", async () => {
            const activeTasks = [];

            // 1. Initial "Order Dispatched" email creates 1 task
            const r1 = await applyEmailTaskDecision({
                emailId: "msg-1",
                threadId: "thread-dpd",
                subject: "Your DPD parcel has been dispatched",
                sender: "noreply@dpd.co.uk",
                dateHeader: "Sat, 29 Nov 2026 08:00:00 GMT",
                taskData: {
                    is_actionable_event: true,
                    action: "create",
                    existing_task_id: 0,
                    title: "DPD: Mechanical Keyboard Delivery",
                    description: "Tracking DPD15509876",
                    priority: "Low",
                    deadline: "2026-11-30",
                    start_time: "09:00",
                    duration: "1",
                    colour: "#33b679"
                },
                activeTasks
            });
            expect(r1.outcome).toBe("created");
            expect(activeTasks).toHaveLength(1);

            // 2. Follow-up "Out for delivery 14:00-15:00" email with AI action: "update" updates the same task
            const r2 = await applyEmailTaskDecision({
                emailId: "msg-2",
                threadId: "thread-dpd-2",
                subject: "Your DPD parcel will be delivered between 14:00 and 15:00",
                sender: "noreply@dpd.co.uk",
                dateHeader: "Sun, 30 Nov 2026 07:30:00 GMT",
                taskData: {
                    is_actionable_event: true,
                    action: "update",
                    existing_task_id: r1.taskId,
                    title: "DPD: Mechanical Keyboard Delivery",
                    description: "Out for delivery (14:00-15:00). Tracking DPD15509876",
                    priority: "Low",
                    deadline: "2026-11-30",
                    start_time: "14:00",
                    duration: "1",
                    colour: "#33b679"
                },
                activeTasks
            });
            expect(r2.outcome).toBe("updated");
            expect(r2.taskId).toBe(r1.taskId);
            expect(activeTasks).toHaveLength(1);
            expect(activeTasks[0].start_time).toBe("14:00");

            // 3. Third repeat email where AI mistakenly says "create" is caught by deterministic safety net
            const r3 = await applyEmailTaskDecision({
                emailId: "msg-3",
                threadId: "thread-dpd-3",
                subject: "Reminder: DPD parcel arriving today",
                sender: "noreply@dpd.co.uk",
                dateHeader: "Sun, 30 Nov 2026 12:00:00 GMT",
                taskData: {
                    is_actionable_event: true,
                    action: "create",
                    existing_task_id: 0,
                    title: "DPD: Mechanical Keyboard Delivery",
                    description: "Tracking DPD15509876",
                    priority: "Low",
                    deadline: "2026-11-30",
                    start_time: "09:00",
                    duration: "1",
                    colour: "#33b679"
                },
                activeTasks
            });
            expect(r3.outcome).toBe("skipped");
            expect(r3.taskId).toBe(r1.taskId);

            // Verify SQLite only has 1 task total with the updated 14:00 slot
            const rows = await new Promise((resolve, reject) => {
                db.all(`SELECT * FROM tasks`, [], (err, r) => (err ? reject(err) : resolve(r)));
            });
            expect(rows).toHaveLength(1);
            expect(rows[0].id).toBe(r1.taskId);
            expect(rows[0].start_time).toBe("14:00");
            expect(rows[0].description).toContain("14:00-15:00");

            // 4. Cancellation email with action: "delete" removes the task
            const r4 = await applyEmailTaskDecision({
                emailId: "msg-4",
                threadId: "thread-dpd-4",
                subject: "Your DPD delivery has been cancelled",
                sender: "noreply@dpd.co.uk",
                dateHeader: "Sun, 30 Nov 2026 13:00:00 GMT",
                taskData: {
                    is_actionable_event: true,
                    action: "delete",
                    existing_task_id: r1.taskId,
                    title: "DPD: Mechanical Keyboard Delivery",
                    description: "Order cancelled",
                    priority: "Low",
                    deadline: "2026-11-30",
                    start_time: "14:00",
                    duration: "1",
                    colour: "#33b679"
                },
                activeTasks
            });
            expect(r4.outcome).toBe("deleted");
            expect(activeTasks).toHaveLength(0);

            const rowsAfterDelete = await new Promise((resolve, reject) => {
                db.all(`SELECT * FROM tasks`, [], (err, r) => (err ? reject(err) : resolve(r)));
            });
            expect(rowsAfterDelete).toHaveLength(0);
        });

        test("formatExistingTasksForPrompt formats tasks compactly and highlights same-thread task", () => {
            const promptText = formatExistingTasksForPrompt(
                [
                    {
                        id: 7,
                        title: "Amazon: Keyboard Delivery",
                        description: "Order 204-1234567-8901234",
                        deadline: "2026-11-30",
                        start_time: "09:00",
                        duration: "1",
                        priority: "Low"
                    }
                ],
                "2026-11-29",
                7
            );
            expect(promptText).toContain("ID 7 [SAME EMAIL THREAD]");
            expect(promptText).toContain("Amazon: Keyboard Delivery");
        });
    });

    describe("AI Week Planner Engine & API", () => {
        test("getWeekWindow calculates coming, current, and next7 week boundaries accurately", () => {
            // Sunday, 29 Nov 2026
            const sundayRef = new Date(2026, 10, 29, 15, 0, 0);

            const coming = getWeekWindow("coming", sundayRef);
            expect(coming.startDate).toBe("2026-11-30");
            expect(coming.endDate).toBe("2026-12-06");
            expect(coming.days).toHaveLength(7);

            const current = getWeekWindow("current", sundayRef);
            expect(current.startDate).toBe("2026-11-23");
            expect(current.endDate).toBe("2026-11-29");
            expect(current.effectiveStartDate).toBe("2026-11-29");
            expect(current.days).toHaveLength(1);

            const next7 = getWeekWindow("next7", sundayRef);
            expect(next7.startDate).toBe("2026-11-29");
            expect(next7.endDate).toBe("2026-12-05");
            expect(next7.days).toHaveLength(7);
        });

        test("buildFixedBusyIntervals excludes previous week-planner events and preserves fixed calendar events", () => {
            const refDate = new Date(2026, 10, 29, 12, 0, 0);
            const weekWindow = getWeekWindow("coming", refDate);

            const calendarEvents = [
                {
                    id: "evt-lecture-1",
                    summary: "COMP2261 AI Lecture",
                    location: "MCS Building",
                    start: "2026-11-30T10:00:00",
                    end: "2026-11-30T11:00:00",
                    isAllDay: false,
                    scheduliteTaskId: null,
                    scheduliteSource: null
                },
                {
                    id: "evt-old-plan-1",
                    summary: "Old Planned Gym",
                    location: "Gym",
                    start: "2026-11-30T21:00:00",
                    end: "2026-11-30T22:00:00",
                    isAllDay: false,
                    scheduliteTaskId: "99",
                    scheduliteSource: "week-planner"
                }
            ];

            const busy = buildFixedBusyIntervals(calendarEvents, [], weekWindow);
            expect(busy).toHaveLength(1);
            expect(busy[0].title).toBe("COMP2261 AI Lecture");
            expect(busy[0].date).toBe("2026-11-30");
        });

        test("validateAndFilterPlannedBlocks drops overlapping blocks and preserves location metadata", () => {
            const refDate = new Date(2026, 10, 29, 12, 0, 0);
            const weekWindow = getWeekWindow("coming", refDate);
            const lectureStart = new Date("2026-11-30T10:00:00").getTime();
            const lectureEnd = new Date("2026-11-30T11:00:00").getTime();

            const fixedBusy = [
                { title: "Lecture", date: "2026-11-30", isAllDay: false, startMs: lectureStart, endMs: lectureEnd }
            ];

            const rawBlocks = [
                {
                    title: "Overlapping Study",
                    location: "Bill Bryson Library",
                    category: "library_study",
                    description: "Should be dropped",
                    priority: "High",
                    date: "2026-11-30",
                    start_time: "10:30",
                    duration: "1",
                    colour: "#4285f4"
                },
                {
                    title: "SWE Project Work",
                    location: "Home",
                    category: "swe_home",
                    description: "Work on requirements and coding",
                    priority: "High",
                    date: "2026-11-30",
                    start_time: "14:00",
                    duration: "2",
                    colour: "#8e24aa"
                },
                {
                    title: "Gym Session",
                    location: "Gym",
                    category: "gym",
                    description: "Push day workout",
                    priority: "Medium",
                    date: "2026-11-30",
                    start_time: "21:30",
                    duration: "1",
                    colour: "#0b8043"
                }
            ];

            const result = validateAndFilterPlannedBlocks(rawBlocks, weekWindow, fixedBusy, refDate);
            expect(result.skippedConflicts).toBe(1);
            expect(result.blocks).toHaveLength(2);
            expect(result.blocks[0].description).toContain("Location: Home");
            expect(result.blocks[1].start_time).toBe("21:30");
            expect(result.blocks[1].duration).toBe("1");
        });

        test("generateWeeklyPlan creates planned blocks and replaces old planned blocks without removing manual tasks", async () => {
            const refDate = new Date(2026, 10, 29, 12, 0, 0);

            // Seed one manual task and one previous planned task in the coming week
            await new Promise((resolve, reject) => {
                db.serialize(() => {
                    db.run(
                        `INSERT INTO tasks (title, description, priority, deadline, start_time, duration, colour, is_planner_task)
                         VALUES ('Manual Lecture Prep', 'Keep me', 'High', '2026-11-30', '10:00', '1', '#d50000', 0)`
                    );
                    db.run(
                        `INSERT INTO tasks (title, description, priority, deadline, start_time, duration, colour, is_planner_task, planner_week_key)
                         VALUES ('Old Planned Block', 'Replace me', 'Low', '2026-12-01', '15:00', '1', '#4285f4', 1, '2026-11-30_2026-12-06')`,
                        (err) => (err ? reject(err) : resolve())
                    );
                });
            });

            const mockModel = async () => ({
                summary: "Planned library study, SWE at home, and late-evening gym.",
                blocks: [
                    {
                        title: "AI Coursework Study",
                        location: "Bill Bryson Library",
                        category: "library_study",
                        description: "Complete P7 notebook",
                        priority: "High",
                        date: "2026-11-30",
                        start_time: "13:00",
                        duration: "2",
                        colour: "#4285f4"
                    },
                    {
                        title: "Gym Session",
                        location: "Gym",
                        category: "gym",
                        description: "Late evening off-peak session",
                        priority: "Medium",
                        date: "2026-12-01",
                        start_time: "21:15",
                        duration: "1",
                        colour: "#0b8043"
                    }
                ]
            });

            const planRes = await generateWeeklyPlan({
                weekMode: "coming",
                nowDate: refDate,
                customInstructions: "Prioritize AI coursework",
                modelCallOverride: mockModel
            });

            expect(planRes.success).toBe(true);
            expect(planRes.replacedCount).toBe(1);
            expect(planRes.createdCount).toBe(2);

            const allTasks = await new Promise((resolve, reject) => {
                db.all(`SELECT * FROM tasks ORDER BY id ASC`, [], (err, rows) => (err ? reject(err) : resolve(rows)));
            });

            // 1 preserved manual task + 2 new planned tasks
            expect(allTasks).toHaveLength(3);
            expect(allTasks.some((t) => t.title === "Manual Lecture Prep" && t.is_planner_task === 0)).toBe(true);
            expect(allTasks.some((t) => t.title === "Old Planned Block")).toBe(false);
            expect(allTasks.filter((t) => t.is_planner_task === 1)).toHaveLength(2);

            // Clearing planned week removes only planner tasks
            const clearRes = await clearPlannedWeek("coming", refDate);
            expect(clearRes.success).toBe(true);
            expect(clearRes.removedCount).toBe(2);

            const remainingTasks = await new Promise((resolve, reject) => {
                db.all(`SELECT * FROM tasks`, [], (err, rows) => (err ? reject(err) : resolve(rows)));
            });
            expect(remainingTasks).toHaveLength(1);
            expect(remainingTasks[0].title).toBe("Manual Lecture Prep");
        });

        test("GET and PUT /api/planner/preferences persist custom scheduling rules", async () => {
            const getInitial = await requestApp(server, "GET", "/api/planner/preferences");
            expect(getInitial.status).toBe(200);
            expect(getInitial.body.preferences).toContain("Bill Bryson Library");
            expect(getInitial.body.preferences).toContain("21:00-22:00");

            const customRules = "- Library for coursework\n- Home for SWE\n- Gym at 21:30 for 1hr\n- Laundry Sunday";
            const putRes = await requestApp(server, "PUT", "/api/planner/preferences", {
                preferences: customRules
            });
            expect(putRes.status).toBe(200);
            expect(putRes.body.success).toBe(true);

            const getAfter = await requestApp(server, "GET", "/api/planner/preferences");
            expect(getAfter.status).toBe(200);
            expect(getAfter.body.preferences).toBe(customRules);
        });

        test("auto-planner triggers on Sunday night once per coming week and persists autoPlan settings", async () => {
            // Default autoPlan is Sunday 20:00
            const initial = await requestApp(server, "GET", "/api/planner/preferences");
            expect(initial.status).toBe(200);
            expect(initial.body.autoPlan.enabled).toBe(true);
            expect(initial.body.autoPlan.dayOfWeek).toBe(0);
            expect(initial.body.autoPlan.time).toBe("20:00");

            // Before 20:00 on Sunday 29 Nov 2026 -> should NOT trigger
            const sundayAfternoon = new Date(2026, 10, 29, 17, 30, 0);
            const beforeRes = shouldTriggerAutoPlan(
                { enabled: true, dayOfWeek: 0, time: "20:00", lastAutoWeekKey: "" },
                sundayAfternoon
            );
            expect(beforeRes.shouldRun).toBe(false);
            expect(beforeRes.reason).toBe("before_time");

            // At 20:05 on Sunday 29 Nov 2026 -> SHOULD trigger once for coming week (2026-11-30_2026-12-06)
            const sundayNight = new Date(2026, 10, 29, 20, 5, 0);
            const mockModel = async () => ({
                summary: "Auto-planned Sunday night schedule.",
                blocks: [
                    {
                        title: "Library Study",
                        location: "Bill Bryson Library",
                        category: "library_study",
                        description: "Auto-scheduled study",
                        priority: "High",
                        date: "2026-11-30",
                        start_time: "14:00",
                        duration: "2",
                        colour: "#4285f4"
                    }
                ]
            });

            const firstRun = await checkAndRunAutoPlan({
                nowDate: sundayNight,
                allowOffline: true,
                modelCallOverride: mockModel
            });
            expect(firstRun.triggered).toBe(true);
            expect(firstRun.result.createdCount).toBe(1);

            // Second tick 1 minute later -> must NOT re-trigger for the same week
            const secondRun = await checkAndRunAutoPlan({
                nowDate: new Date(2026, 10, 29, 20, 6, 0),
                allowOffline: true,
                modelCallOverride: mockModel
            });
            expect(secondRun.triggered).toBe(false);
            expect(secondRun.reason).toBe("already_ran");

            // Updating autoPlan schedule via PUT /api/planner/preferences
            const putAuto = await requestApp(server, "PUT", "/api/planner/preferences", {
                autoPlan: { enabled: false, dayOfWeek: 6, time: "21:30" }
            });
            expect(putAuto.status).toBe(200);
            expect(putAuto.body.autoPlan.enabled).toBe(false);
            expect(putAuto.body.autoPlan.dayOfWeek).toBe(6);
            expect(putAuto.body.autoPlan.time).toBe("21:30");
        });

        test("listGoogleCalendarEvents reads events across primary and secondary/subscribed calendars", async () => {
            const { calendar } = require("../server/googleAuth");
            saveTokensToDb({
                access_token: "ya29.test_multi_cal",
                refresh_token: "1//test_refresh",
                scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly",
                expiry_date: Date.now() + 3600 * 1000
            });

            const origCalList = calendar.calendarList.list;
            const origEventsList = calendar.events.list;

            calendar.calendarList.list = jest.fn().mockResolvedValue({
                data: {
                    items: [
                        { id: "primary", summary: "Primary", selected: true },
                        { id: "durham-timetable@import.calendar.google.com", summary: "Durham Timetable", selected: true },
                        { id: "hidden-cal@group.calendar.google.com", summary: "Hidden", selected: false }
                    ]
                }
            });

            calendar.events.list = jest.fn().mockImplementation(async ({ calendarId }) => {
                if (calendarId === "primary") {
                    return {
                        data: {
                            items: [
                                {
                                    id: "evt-primary-1",
                                    summary: "Matillion Tech Test",
                                    start: { dateTime: "2026-11-30T09:00:00Z" },
                                    end: { dateTime: "2026-11-30T10:00:00Z" }
                                }
                            ]
                        }
                    };
                }
                if (calendarId === "durham-timetable@import.calendar.google.com") {
                    return {
                        data: {
                            items: [
                                {
                                    id: "evt-lecture-1",
                                    summary: "COMP2281: Software Engineering",
                                    location: "TLC033",
                                    start: { dateTime: "2026-12-01T09:00:00Z" },
                                    end: { dateTime: "2026-12-01T10:00:00Z" }
                                }
                            ]
                        }
                    };
                }
                return { data: { items: [] } };
            });

            try {
                const res = await listGoogleCalendarEvents("2026-11-30T00:00:00Z", "2026-12-06T23:59:59Z");
                expect(res.connected).toBe(true);
                expect(res.needsCalendarReauth).toBe(false);
                expect(res.calendarsChecked).toBe(2);
                expect(res.events).toHaveLength(2);
                expect(res.events.some((e) => e.summary === "COMP2281: Software Engineering" && e.calendarName === "Durham Timetable")).toBe(true);
                expect(res.events.some((e) => e.summary === "Matillion Tech Test")).toBe(true);
            } finally {
                calendar.calendarList.list = origCalList;
                calendar.events.list = origEventsList;
                markGoogleTokenExpired();
            }
        });

        test("generateWeeklyPlan passes configured ⚙️ Rules colour mappings to the planner and uses them for fallbacks", async () => {
            // Update 'deadlines' rule colour to Grape (#8e24aa) via the existing Rules endpoint
            const updateRes = await requestApp(server, "PUT", "/api/email-categories", {
                categories: [{ category_key: "deadlines", colour: "#8e24aa" }]
            });
            expect(updateRes.status).toBe(200);

            let receivedColourRules = null;
            const refDate = new Date(2026, 10, 29, 12, 0, 0);

            const planRes = await generateWeeklyPlan({
                weekMode: "coming",
                nowDate: refDate,
                modelCallOverride: async (_prompt, colourRules) => {
                    receivedColourRules = colourRules;
                    return {
                        summary: "Uses configured category colours.",
                        blocks: [
                            {
                                title: "AI Coursework",
                                location: "Bill Bryson Library",
                                category: "library_study",
                                description: "Work on portfolio",
                                priority: "High",
                                date: "2026-11-30",
                                start_time: "14:00",
                                duration: "2",
                                // Invalid colour triggers fallback to user's configured 'deadlines' colour
                                colour: "not-a-hex"
                            }
                        ]
                    };
                }
            });

            expect(planRes.success).toBe(true);
            expect(Array.isArray(receivedColourRules)).toBe(true);
            const deadlinesRule = receivedColourRules.find((r) => r.category_key === "deadlines");
            expect(deadlinesRule.colour).toBe("#8e24aa");
            expect(planRes.tasks[0].colour).toBe("#8e24aa");
        });
    });

    describe("Voice Assistant Engine & Tools", () => {
        test("executeVoiceTool creates, updates, lists, and deletes scheduled & quick tasks", async () => {
            const state = { mutated: { tasks: false, dayTasks: false }, actions: [] };

            const created = await executeVoiceTool("create_scheduled_task", {
                title: "Gym Session",
                deadline: "2026-12-01",
                start_time: "21:30",
                duration: "1",
                priority: "Medium"
            }, state);
            expect(created.success).toBe(true);
            expect(state.mutated.tasks).toBe(true);

            const updated = await executeVoiceTool("update_scheduled_task", {
                id: created.id,
                start_time: "22:00"
            }, state);
            expect(updated.success).toBe(true);
            expect(updated.start_time).toBe("22:00");
            expect(updated.title).toBe("Gym Session");

            const listed = await executeVoiceTool("get_scheduled_tasks", { date: "2026-12-01" }, state);
            expect(listed.count).toBe(1);
            expect(listed.tasks[0].start_time).toBe("22:00");

            const quick = await executeVoiceTool("add_quick_task", { title: "Buy oats" }, state);
            expect(quick.success).toBe(true);
            expect(state.mutated.dayTasks).toBe(true);

            const toggled = await executeVoiceTool("toggle_quick_task", { id: quick.task.id }, state);
            expect(toggled.task.completed).toBe(true);
        });

        test("handleVoiceTurn executes tool calls returned by Gemini Interactions API and returns final spoken reply", async () => {
            let callCount = 0;
            let seenSystemInstruction = "";
            const mockAiClient = {
                interactions: {
                    create: async (params) => {
                        callCount += 1;
                        if (callCount === 1) {
                            seenSystemInstruction = params.system_instruction || "";
                            return {
                                id: "int-1",
                                steps: [
                                    {
                                        type: "function_call",
                                        id: "call-1",
                                        name: "add_quick_task",
                                        arguments: { title: "Email supervisor" }
                                    }
                                ]
                            };
                        }
                        expect(params.previous_interaction_id).toBe("int-1");
                        expect(params.input[0].type).toBe("function_result");
                        expect(params.input[0].call_id).toBe("call-1");
                        return {
                            id: "int-2",
                            output_text: "I've added Email supervisor to your quick tasks.",
                            steps: []
                        };
                    }
                }
            };

            const res = await handleVoiceTurn({
                message: "Add email supervisor to my quick tasks",
                timezone: "Europe/London",
                aiClient: mockAiClient
            });

            expect(seenSystemInstruction).toContain("Category Colour Rules");
            expect(seenSystemInstruction).toContain("Meetings & Lectures");
            expect(res.reply).toBe("I've added Email supervisor to your quick tasks.");
            expect(res.interactionId).toBe("int-2");
            expect(res.mutated.dayTasks).toBe(true);
            expect(res.actions).toContain('Added quick task "Email supervisor"');
            expect(getVoiceStatus()).toHaveProperty("ttsProvider");
        });
    });

    describe("Static Asset Cache Headers", () => {
        test("serves HTML, CSS, and JS files with Cache-Control: no-store", async () => {
            const indexRes = await requestApp(server, "GET", "/");
            const cssRes = await requestApp(server, "GET", "/style.css");
            const jsRes = await requestApp(server, "GET", "/js/tasks.js");

            expect(indexRes.status).toBe(200);
            expect(indexRes.headers["cache-control"]).toBe("no-store");

            expect(cssRes.status).toBe(200);
            expect(cssRes.headers["cache-control"]).toBe("no-store");

            expect(jsRes.status).toBe(200);
            expect(jsRes.headers["cache-control"]).toBe("no-store");
        });
    });

    describe("Mobile Home Screen Web Push & Overdue Check-In", () => {
        test("computes task end timestamps and evaluates grace period, snooze, and 24h cooldown", () => {
            const now = new Date("2026-12-04T15:00:00");

            const futureTask = {
                id: 1,
                title: "Future Task",
                deadline: "2026-12-04",
                start_time: "16:00",
                duration: "1"
            };
            expect(isTaskOverdue(futureTask, now, 5)).toBe(false);

            const inProgressTask = {
                id: 2,
                title: "In Progress Task",
                deadline: "2026-12-04",
                start_time: "14:00",
                duration: "2"
            };
            expect(isTaskOverdue(inProgressTask, now, 5)).toBe(false);

            // Ended at 14:57 -> within 5-minute grace period at 15:00
            const withinGraceTask = {
                id: 3,
                title: "Just Ended",
                deadline: "2026-12-04",
                start_time: "13:57",
                duration: "1"
            };
            expect(isTaskOverdue(withinGraceTask, now, 5)).toBe(false);
            expect(isTaskOverdue(withinGraceTask, now, 0)).toBe(true);

            // Ended at 14:00 -> past 5-minute grace period
            const overdueTask = {
                id: 4,
                title: "Coursework Review",
                deadline: "2026-12-04",
                start_time: "12:00",
                duration: "2"
            };
            expect(computeTaskEndDate(overdueTask).getHours()).toBe(14);
            expect(isTaskOverdue(overdueTask, now, 5)).toBe(true);
            expect(isTaskEligibleForOverduePush(overdueTask, now, { graceMinutes: 5, repeatHours: 24 })).toBe(true);

            // Snoozed until 18:00 -> suppressed
            const snoozedTask = {
                ...overdueTask,
                overdue_snoozed_until: new Date("2026-12-04T18:00:00Z").toISOString()
            };
            expect(isTaskEligibleForOverduePush(snoozedTask, new Date("2026-12-04T15:00:00Z"))).toBe(false);

            // Notified 3 hours ago -> suppressed by 24h cooldown
            const recentlyNotified = {
                ...overdueTask,
                overdue_notified_at: new Date("2026-12-04T12:00:00Z").toISOString()
            };
            expect(isTaskEligibleForOverduePush(recentlyNotified, new Date("2026-12-04T15:00:00Z"), { graceMinutes: 5, repeatHours: 24 })).toBe(false);

            // Notified 25 hours ago -> eligible again
            const oldNotified = {
                ...overdueTask,
                overdue_notified_at: new Date("2026-12-03T14:00:00Z").toISOString()
            };
            expect(isTaskEligibleForOverduePush(oldNotified, new Date("2026-12-04T15:00:00Z"), { graceMinutes: 5, repeatHours: 24 })).toBe(true);
        });

        test("buildOverdueNotificationPayload formats single-task and multi-task payloads", () => {
            const single = buildOverdueNotificationPayload([
                {
                    id: 42,
                    title: "Submit Lab Report",
                    deadline: "2026-12-04",
                    start_time: "11:00",
                    duration: "1"
                }
            ], 1);

            expect(single.title).toBe('Did you finish "Submit Lab Report"?');
            expect(single.data.taskId).toBe(42);
            expect(single.data.url).toBe("/?checkin=42");
            expect(single.actions).toHaveLength(2);

            const batch = buildOverdueNotificationPayload([
                { id: 10, title: "Task A", deadline: "2026-12-03", start_time: "09:00", duration: "1" },
                { id: 11, title: "Task B", deadline: "2026-12-04", start_time: "10:00", duration: "1" }
            ], 3);

            expect(batch.title).toBe("2 tasks passed their deadline");
            expect(batch.body).toContain('Did you finish "Task A" and 1 other task?');
            expect(batch.data.taskIds).toEqual([10, 11]);
            expect(batch.data.overdueCount).toBe(3);
        });

        test("push subscription API enforces mobile PWA only and manages status, overdue tasks, and snooze", async () => {
            resetVapidCacheForTests();
            const keyRes = await requestApp(server, "GET", "/api/push/public-key");
            expect(keyRes.status).toBe(200);
            expect(keyRes.body.enabled).toBe(true);
            expect(typeof keyRes.body.publicKey).toBe("string");
            expect(keyRes.body.publicKey.length).toBeGreaterThan(20);

            const sampleSub = {
                endpoint: "https://web.push.apple.com/QTestEndpoint123",
                keys: {
                    p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk=",
                    auth: "tBHItJI5svbpez7KI4CCXg=="
                }
            };

            // Reject non-mobile / non-PWA subscription
            const rejectRes = await requestApp(server, "POST", "/api/push/subscribe", {
                subscription: sampleSub,
                isMobilePwa: false
            });
            expect(rejectRes.status).toBe(400);
            expect(rejectRes.body.success).toBe(false);

            // Accept mobile Home Screen PWA subscription
            const acceptRes = await requestApp(server, "POST", "/api/push/subscribe", {
                subscription: sampleSub,
                isMobilePwa: true,
                deviceLabel: "iPhone Home Screen"
            });
            expect(acceptRes.status).toBe(200);
            expect(acceptRes.body.subscribed).toBe(true);

            // Create an overdue task and verify status + overdue-tasks
            const saveRes = await requestApp(server, "POST", "/api/save-task", {
                title: "Old Overdue Task",
                description: "Needs cleanup",
                priority: "High",
                deadline: "2020-01-01",
                start_time: "09:00",
                duration: "1",
                colour: "#d50000"
            });
            expect(saveRes.status).toBe(200);

            const statusRes = await requestApp(
                server,
                "GET",
                `/api/push/status?endpoint=${encodeURIComponent(sampleSub.endpoint)}`
            );
            expect(statusRes.status).toBe(200);
            expect(statusRes.body.subscribed).toBe(true);
            expect(statusRes.body.subscriptionCount).toBe(1);
            expect(statusRes.body.overdueCount).toBe(1);

            const overdueRes = await requestApp(server, "GET", "/api/push/overdue-tasks");
            expect(overdueRes.status).toBe(200);
            expect(overdueRes.body.tasks).toHaveLength(1);
            expect(overdueRes.body.tasks[0].title).toBe("Old Overdue Task");

            const snoozeRes = await requestApp(server, "POST", `/api/push/tasks/${saveRes.body.taskId}/snooze`, {
                hours: 24
            });
            expect(snoozeRes.status).toBe(200);
            expect(snoozeRes.body.success).toBe(true);

            // Unsubscribe removes subscription cleanly
            const unsubRes = await requestApp(server, "POST", "/api/push/unsubscribe", {
                endpoint: sampleSub.endpoint
            });
            expect(unsubRes.status).toBe(200);
            expect(unsubRes.body.subscribed).toBe(false);

            const statusAfter = await requestApp(
                server,
                "GET",
                `/api/push/status?endpoint=${encodeURIComponent(sampleSub.endpoint)}`
            );
            expect(statusAfter.body.subscribed).toBe(false);
        });

        test("checkAndSendOverdueNotifications delivers batches, prevents duplicate sends, cleans 410 subscriptions, and resets on PUT update", async () => {
            await requestApp(server, "POST", "/api/push/subscribe", {
                subscription: {
                    endpoint: "https://web.push.apple.com/ActivePhone",
                    keys: { p256dh: "key1", auth: "auth1" }
                },
                isMobilePwa: true
            });
            await requestApp(server, "POST", "/api/push/subscribe", {
                subscription: {
                    endpoint: "https://web.push.apple.com/ExpiredPhone",
                    keys: { p256dh: "key2", auth: "auth2" }
                },
                isMobilePwa: true
            });

            const t1 = await requestApp(server, "POST", "/api/save-task", {
                title: "Overdue One",
                description: "D1",
                priority: "High",
                deadline: "2026-12-04",
                start_time: "08:00",
                duration: "1",
                colour: "#d50000"
            });
            const t2 = await requestApp(server, "POST", "/api/save-task", {
                title: "Overdue Two",
                description: "D2",
                priority: "Medium",
                deadline: "2026-12-04",
                start_time: "10:00",
                duration: "1",
                colour: "#4285f4"
            });

            const deliveredPayloads = [];
            const sendMock = async (sub, payloadStr) => {
                if (sub.endpoint.includes("ExpiredPhone")) {
                    const err = new Error("Gone");
                    err.statusCode = 410;
                    throw err;
                }
                deliveredPayloads.push(JSON.parse(payloadStr));
            };

            const nowCheck = new Date("2026-12-04T12:00:00");
            const firstRun = await checkAndSendOverdueNotifications({
                nowDate: nowCheck,
                sendNotificationOverride: sendMock
            });

            expect(firstRun.sent).toBe(1);
            expect(firstRun.removed).toBe(1);
            expect(firstRun.eligibleCount).toBe(2);
            expect(deliveredPayloads).toHaveLength(1);
            expect(deliveredPayloads[0].title).toBe("2 tasks passed their deadline");

            // Immediate second run skips already-notified tasks
            const secondRun = await checkAndSendOverdueNotifications({
                nowDate: new Date("2026-12-04T12:15:00"),
                sendNotificationOverride: sendMock
            });
            expect(secondRun.sent).toBe(0);
            expect(secondRun.eligibleCount).toBe(0);

            // Expired subscription was removed from DB
            const statusCheck = await requestApp(server, "GET", "/api/push/status");
            expect(statusCheck.body.subscriptionCount).toBe(1);

            // Editing/rescheduling task 1 clears overdue_notified_at and overdue_snoozed_until
            await snoozeOverdueTask(t1.body.taskId, 24, nowCheck);
            const updateRes = await requestApp(server, "PUT", `/api/update-task/${t1.body.taskId}`, {
                title: "Overdue One",
                description: "D1",
                priority: "High",
                deadline: "2026-12-04",
                start_time: "11:00",
                duration: "1",
                colour: "#d50000"
            });
            expect(updateRes.status).toBe(200);

            const thirdRun = await checkAndSendOverdueNotifications({
                nowDate: new Date("2026-12-04T12:30:00"),
                sendNotificationOverride: sendMock
            });
            expect(thirdRun.sent).toBe(1);
            expect(thirdRun.taskIds).toEqual([t1.body.taskId]);
        });
    });
});

