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
    applyEmailTaskDecision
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
});

