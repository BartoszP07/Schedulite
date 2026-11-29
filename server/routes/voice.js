const express = require("express");
const {
    handleVoiceTurn,
    getVoiceStatus,
    synthesizeSpeech
} = require("../voiceAssistant");

const router = express.Router();

router.get("/api/voice/status", (req, res) => {
    res.json(getVoiceStatus());
});

router.post("/api/voice/chat", async (req, res) => {
    try {
        const { message, interactionId, timezone } = req.body || {};
        if (!message || !String(message).trim()) {
            return res.status(400).json({ error: "Message is required." });
        }

        const result = await handleVoiceTurn({
            message: String(message),
            interactionId: interactionId || null,
            timezone: timezone || null
        });

        res.json(result);
    } catch (err) {
        console.error("Voice assistant error:", err);
        res.status(500).json({
            error: err.message || "Failed to process voice request."
        });
    }
});

router.post("/api/voice/tts", async (req, res) => {
    try {
        const text = String(req.body?.text || "").trim();
        if (!text) {
            return res.status(400).json({ error: "Text is required." });
        }

        const result = await synthesizeSpeech(text);
        if (!result.available) {
            return res.status(503).json({
                fallback: "browser",
                reason: result.reason || "Server TTS unavailable"
            });
        }

        res.setHeader("Content-Type", result.contentType);
        res.setHeader("Cache-Control", "no-store");
        res.send(result.buffer);
    } catch (err) {
        console.warn("TTS synthesis failed, client will fall back to browser voice:", err.message);
        res.status(503).json({
            fallback: "browser",
            reason: err.message || "TTS server unreachable"
        });
    }
});

module.exports = router;
