const express = require("express");
const { db, normaliseDayTaskColour, formatDayTask } = require("../db");

const router = express.Router();

router.get("/api/day-tasks", (req, res) => {
    const sql = `SELECT * FROM day_tasks ORDER BY pinned DESC, completed ASC, id DESC`;
    db.all(sql, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json((rows || []).map(formatDayTask));
    });
});

router.post("/api/day-tasks", (req, res) => {
    const title = (req.body.title || "").trim();
    const description = (req.body.description || "").trim();

    if (!title) {
        return res.status(400).json({ error: "Task name is required" });
    }

    const sql = `INSERT INTO day_tasks (title, description, completed, colour) VALUES (?, ?, 0, ?)`;
    db.run(sql, [title, description, normaliseDayTaskColour(req.body.colour)], function (err) {
        if (err) return res.status(500).json({ error: err.message });

        db.get(`SELECT * FROM day_tasks WHERE id = ?`, [this.lastID], (getErr, row) => {
            if (getErr) return res.status(500).json({ error: getErr.message });
            res.status(201).json(formatDayTask(row));
        });
    });
});

router.put("/api/day-tasks/:id", (req, res) => {
    const taskId = Number(req.params.id);
    const title = (req.body.title || "").trim();
    const description = (req.body.description || "").trim();

    if (!title) {
        return res.status(400).json({ error: "Task name cannot be empty" });
    }

    // Keep the existing colour if the client didn't send one
    const colour = req.body.colour === undefined ? null : normaliseDayTaskColour(req.body.colour);
    const sql = `UPDATE day_tasks SET title = ?, description = ?, colour = COALESCE(?, colour) WHERE id = ?`;
    db.run(sql, [title, description, colour, taskId], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: "Task not found" });

        db.get(`SELECT * FROM day_tasks WHERE id = ?`, [taskId], (getErr, row) => {
            if (getErr) return res.status(500).json({ error: getErr.message });
            res.json(formatDayTask(row));
        });
    });
});

router.patch("/api/day-tasks/:id/toggle", (req, res) => {
    const taskId = Number(req.params.id);

    db.get(`SELECT * FROM day_tasks WHERE id = ?`, [taskId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: "Task not found" });

        const nextState = row.completed ? 0 : 1;
        db.run(`UPDATE day_tasks SET completed = ? WHERE id = ?`, [nextState, taskId], function (updateErr) {
            if (updateErr) return res.status(500).json({ error: updateErr.message });

            db.get(`SELECT * FROM day_tasks WHERE id = ?`, [taskId], (getErr, updatedRow) => {
                if (getErr) return res.status(500).json({ error: getErr.message });
                res.json(formatDayTask(updatedRow));
            });
        });
    });
});

router.patch("/api/day-tasks/:id/pin", (req, res) => {
    const taskId = Number(req.params.id);

    db.get(`SELECT * FROM day_tasks WHERE id = ?`, [taskId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: "Task not found" });

        const nextPinState = row.pinned ? 0 : 1;
        db.run(`UPDATE day_tasks SET pinned = ? WHERE id = ?`, [nextPinState, taskId], function (updateErr) {
            if (updateErr) return res.status(500).json({ error: updateErr.message });

            db.get(`SELECT * FROM day_tasks WHERE id = ?`, [taskId], (getErr, updatedRow) => {
                if (getErr) return res.status(500).json({ error: getErr.message });
                res.json(formatDayTask(updatedRow));
            });
        });
    });
});

router.delete("/api/day-tasks/completed", (req, res) => {
    db.run(`DELETE FROM day_tasks WHERE completed = 1`, [], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ deletedCount: this.changes });
    });
});

router.delete("/api/day-tasks/:id", (req, res) => {
    const taskId = Number(req.params.id);
    db.run(`DELETE FROM day_tasks WHERE id = ?`, [taskId], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: "Task not found" });
        res.json({ message: "Task deleted" });
    });
});

module.exports = router;
