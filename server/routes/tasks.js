const express = require("express");
const { db } = require("../db");
const { syncTaskWithGoogleCalendar, deleteGoogleCalendarEvent } = require("../googleCalendar");

const router = express.Router();

router.post("/api/save-task", (req, res) => {
    const { title, description, priority, deadline, start_time, duration, colour } = req.body;

    const sql = `INSERT INTO tasks (title, description, priority, deadline, start_time, duration, colour)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`;

    db.run(sql, [title, description, priority, deadline, start_time, duration, colour], function (err) {
        if (err) return res.status(400).json({ error: err.message });

        const newTaskId = this.lastID;

        // Automatically sync the newly created task with Google Calendar
        syncTaskWithGoogleCalendar(newTaskId);

        res.json({
            message: "Task successfully saved",
            taskId: newTaskId
        });
    });
});

router.put("/api/update-task/:id", (req, res) => {
    const taskId = req.params.id;
    const { title, description, priority, deadline, start_time, duration, colour } = req.body;

    const sql = `UPDATE tasks
                 SET title = ?, description = ?, priority = ?, deadline = ?, start_time = ?, duration = ?, colour = ?,
                     overdue_notified_at = '', overdue_snoozed_until = ''
                 WHERE id = ?`;

    db.run(sql, [title, description, priority, deadline, start_time, duration, colour, taskId], function (err) {
        if (err) return res.status(400).json({ error: err.message });

        if (this.changes === 0) {
            return res.status(404).json({ message: "Task not found" });
        }

        // Automatically update (or create if missing) the linked Google Calendar event
        syncTaskWithGoogleCalendar(taskId);

        res.json({ message: "Task successfully updated" });
    });
});

router.delete("/api/delete-task/:id", (req, res) => {
    const taskId = req.params.id;

    db.get(`SELECT google_event_id FROM tasks WHERE id = ?`, [taskId], (selectErr, row) => {
        if (selectErr) return res.status(400).json({ error: selectErr.message });

        const sql = `DELETE FROM tasks WHERE id = ?`;

        db.run(sql, [taskId], function (err) {
            if (err) return res.status(400).json({ error: err.message });

            if (this.changes === 0) {
                return res.status(404).json({ message: "Task not found" });
            }

            // Automatically delete the linked Google Calendar event if present
            if (row && row.google_event_id) {
                deleteGoogleCalendarEvent(row.google_event_id);
            }

            res.json({ message: "Task successfully deleted" });
        });
    });
});

router.delete("/api/complete-task/:id", (req, res) => {
    const taskId = req.params.id;

    // Remove the completed task from SQLite without deleting the Google Calendar event
    const sql = `DELETE FROM tasks WHERE id = ?`;

    db.run(sql, [taskId], function (err) {
        if (err) return res.status(400).json({ error: err.message });

        if (this.changes === 0) {
            return res.status(404).json({ message: "Task not found" });
        }

        res.json({ message: "Task marked as complete and removed from database" });
    });
});

router.get("/api/get-tasks", (req, res) => {
    const sql = `SELECT * FROM tasks ORDER BY deadline ASC`;

    db.all(sql, [], (err, rows) => {
        if (err) return res.status(400).json({ error: err.message });
        res.json(rows);
    });
});

module.exports = router;
