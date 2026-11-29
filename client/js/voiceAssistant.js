(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.voiceAssistant = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initVoiceAssistant({ utils, onTasksMutated, onDayTasksMutated } = {}) {
        const isTestEnv = Boolean(utils && utils.isTestEnv);

        const fabBtn = document.getElementById("voice-assistant-fab");
        const panelEl = document.getElementById("voice-assistant-panel");
        const closeBtn = document.getElementById("voice-close-btn");
        const resetBtn = document.getElementById("voice-reset-btn");
        const statusBadge = document.getElementById("voice-status-badge");
        const ttsModeBadge = document.getElementById("voice-tts-badge");
        const callOrbBtn = document.getElementById("voice-call-orb");
        const callOrbLabel = document.getElementById("voice-orb-label");
        const liveCaptionEl = document.getElementById("voice-live-caption");
        const callToggleBtn = document.getElementById("voice-call-toggle-btn");
        const muteBtn = document.getElementById("voice-mute-btn");
        const speakerBtn = document.getElementById("voice-speaker-btn");
        const transcriptLog = document.getElementById("voice-transcript-log");
        const textForm = document.getElementById("voice-text-form");
        const textInput = document.getElementById("voice-text-input");

        let isOpen = false;
        let callActive = false;
        let isMuted = false;
        let speakerEnabled = true;
        let state = "idle"; // idle | listening | thinking | speaking
        let interactionId = null;
        let recognition = null;
        let currentAudio = null;
        let currentAudioUrl = null;
        let restartTimer = null;
        let serverTtsAvailable = true;

        function getSpeechRecognitionCtor() {
            if (typeof window === "undefined") return null;
            return window.SpeechRecognition || window.webkitSpeechRecognition || null;
        }

        function setVisualState(nextState, captionText) {
            state = nextState;
            if (panelEl) {
                panelEl.dataset.voiceState = nextState;
            }
            if (fabBtn) {
                fabBtn.classList.toggle("voice-call-live", callActive);
            }
            if (statusBadge) {
                const labels = {
                    idle: callActive ? (isMuted ? "Muted" : "On Call") : "Ready",
                    listening: "Listening...",
                    thinking: "Thinking...",
                    speaking: "Speaking..."
                };
                statusBadge.textContent = labels[nextState] || "Ready";
            }
            if (callOrbLabel) {
                if (!callActive && nextState === "idle") {
                    callOrbLabel.textContent = "Tap to Call";
                } else if (nextState === "listening") {
                    callOrbLabel.textContent = "Listening";
                } else if (nextState === "thinking") {
                    callOrbLabel.textContent = "Thinking";
                } else if (nextState === "speaking") {
                    callOrbLabel.textContent = "Tap to Interrupt";
                } else if (isMuted) {
                    callOrbLabel.textContent = "Muted";
                } else {
                    callOrbLabel.textContent = "On Call";
                }
            }
            if (callToggleBtn) {
                callToggleBtn.textContent = callActive ? "End Call" : "Start Call";
                callToggleBtn.classList.toggle("voice-call-active", callActive);
            }
            if (muteBtn) {
                muteBtn.textContent = isMuted ? "Unmute" : "Mute";
                muteBtn.disabled = !callActive;
            }
            if (speakerBtn) {
                speakerBtn.textContent = speakerEnabled ? "Voice: On" : "Voice: Off";
            }
            if (liveCaptionEl && captionText !== undefined) {
                liveCaptionEl.textContent = captionText;
            }
        }

        function appendTranscriptItem(role, text, actions = []) {
            if (!transcriptLog) return;
            const emptyHint = transcriptLog.querySelector(".voice-empty-hint");
            if (emptyHint) emptyHint.remove();

            const item = document.createElement("div");
            item.className = `voice-msg voice-msg-${role}`;

            const bubble = document.createElement("p");
            bubble.className = "voice-msg-text";
            bubble.textContent = text;
            item.appendChild(bubble);

            if (Array.isArray(actions) && actions.length > 0) {
                const actionsWrap = document.createElement("div");
                actionsWrap.className = "voice-actions-list";
                actions.forEach((act) => {
                    const pill = document.createElement("span");
                    pill.className = "voice-action-pill";
                    pill.textContent = `✓ ${act}`;
                    actionsWrap.appendChild(pill);
                });
                item.appendChild(actionsWrap);
            }

            transcriptLog.appendChild(item);
            transcriptLog.scrollTop = transcriptLog.scrollHeight;
        }

        function stopAudioPlayback() {
            if (currentAudio) {
                try {
                    currentAudio.pause();
                    currentAudio.onended = null;
                    currentAudio.onerror = null;
                } catch {}
                currentAudio = null;
            }
            if (currentAudioUrl && typeof URL !== "undefined" && URL.revokeObjectURL) {
                URL.revokeObjectURL(currentAudioUrl);
                currentAudioUrl = null;
            }
            if (typeof window !== "undefined" && window.speechSynthesis) {
                try {
                    window.speechSynthesis.cancel();
                } catch {}
            }
        }

        function stopRecognition() {
            if (restartTimer) {
                clearTimeout(restartTimer);
                restartTimer = null;
            }
            if (recognition) {
                try {
                    recognition.onresult = null;
                    recognition.onerror = null;
                    recognition.onend = null;
                    recognition.abort();
                } catch {}
                recognition = null;
            }
        }

        function scheduleNextListen(delayMs = 350) {
            if (!callActive || isMuted) {
                setVisualState("idle", callActive && isMuted ? "Microphone muted." : "");
                return;
            }
            if (restartTimer) clearTimeout(restartTimer);
            restartTimer = setTimeout(() => {
                restartTimer = null;
                if (callActive && !isMuted && state !== "thinking" && state !== "speaking") {
                    startListeningTurn();
                }
            }, delayMs);
        }

        function speakWithBrowserFallback(text) {
            return new Promise((resolve) => {
                if (typeof window === "undefined" || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
                    resolve();
                    return;
                }
                try {
                    window.speechSynthesis.cancel();
                    const utterance = new SpeechSynthesisUtterance(text);
                    utterance.lang = "en-GB";
                    utterance.rate = 1.04;
                    utterance.onend = () => resolve();
                    utterance.onerror = () => resolve();
                    window.speechSynthesis.speak(utterance);
                } catch {
                    resolve();
                }
            });
        }

        async function speakText(text) {
            if (!speakerEnabled || !text) return;
            stopAudioPlayback();
            setVisualState("speaking", "Speaking...");

            if (serverTtsAvailable) {
                try {
                    const res = await fetch("/api/voice/tts", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ text })
                    });

                    if (res.ok) {
                        const blob = await res.blob();
                        currentAudioUrl = URL.createObjectURL(blob);
                        await new Promise((resolve) => {
                            const audio = new Audio(currentAudioUrl);
                            currentAudio = audio;
                            audio.onended = () => resolve();
                            audio.onerror = () => resolve();
                            audio.play().catch(() => resolve());
                        });
                        stopAudioPlayback();
                        return;
                    }

                    if (res.status === 503) {
                        serverTtsAvailable = false;
                        if (ttsModeBadge) ttsModeBadge.textContent = "Browser Voice";
                    }
                } catch {
                    serverTtsAvailable = false;
                    if (ttsModeBadge) ttsModeBadge.textContent = "Browser Voice";
                }
            }

            await speakWithBrowserFallback(text);
        }

        async function sendMessageToAssistant(messageText) {
            const cleaned = String(messageText || "").trim();
            if (!cleaned) return null;

            stopRecognition();
            stopAudioPlayback();
            appendTranscriptItem("user", cleaned);
            setVisualState("thinking", "Checking your schedule...");

            let timezone = "Europe/London";
            try {
                timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || timezone;
            } catch {}

            try {
                const res = await fetch("/api/voice/chat", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        message: cleaned,
                        interactionId,
                        timezone
                    })
                });

                const data = await res.json();
                if (!res.ok) {
                    throw new Error(data.error || "Assistant request failed.");
                }

                if (data.interactionId) {
                    interactionId = data.interactionId;
                }

                appendTranscriptItem("assistant", data.reply, data.actions || []);

                if (data.mutated && data.mutated.tasks && typeof onTasksMutated === "function") {
                    onTasksMutated();
                }
                if (data.mutated && data.mutated.dayTasks && typeof onDayTasksMutated === "function") {
                    onDayTasksMutated();
                }

                if (speakerEnabled) {
                    await speakText(data.reply);
                }

                if (callActive && !isMuted) {
                    scheduleNextListen(350);
                } else {
                    setVisualState("idle", "");
                }

                return data;
            } catch (err) {
                const errorMsg = err.message || "Sorry, something went wrong.";
                appendTranscriptItem("error", errorMsg);
                if (callActive && !isMuted) {
                    scheduleNextListen(900);
                } else {
                    setVisualState("idle", errorMsg);
                }
                return null;
            }
        }

        function startListeningTurn() {
            const SpeechRecognitionCtor = getSpeechRecognitionCtor();
            if (!SpeechRecognitionCtor) {
                callActive = false;
                setVisualState("idle", "Voice input isn't supported in this browser — type below instead.");
                return;
            }

            stopRecognition();
            const rec = new SpeechRecognitionCtor();
            rec.lang = "en-GB";
            rec.continuous = false;
            rec.interimResults = true;
            rec.maxAlternatives = 1;

            let finalTranscript = "";
            let handledResult = false;

            rec.onstart = () => {
                setVisualState("listening", "Speak now...");
            };

            rec.onresult = (event) => {
                let interim = "";
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const transcript = event.results[i][0]?.transcript || "";
                    if (event.results[i].isFinal) {
                        finalTranscript += transcript;
                    } else {
                        interim += transcript;
                    }
                }
                const preview = (finalTranscript || interim).trim();
                if (preview && liveCaptionEl) {
                    liveCaptionEl.textContent = `"${preview}"`;
                }
                if (finalTranscript.trim() && !handledResult) {
                    handledResult = true;
                    const spoken = finalTranscript.trim();
                    stopRecognition();
                    sendMessageToAssistant(spoken);
                }
            };

            rec.onerror = (event) => {
                if (event.error === "no-speech" && callActive && !isMuted) {
                    scheduleNextListen(300);
                    return;
                }
                if (event.error === "not-allowed" || event.error === "service-not-allowed") {
                    callActive = false;
                    setVisualState("idle", "Microphone permission denied.");
                    return;
                }
                if (callActive && !isMuted && state === "listening") {
                    scheduleNextListen(600);
                }
            };

            rec.onend = () => {
                if (!handledResult && callActive && !isMuted && state === "listening") {
                    scheduleNextListen(300);
                }
            };

            recognition = rec;
            try {
                rec.start();
            } catch {
                scheduleNextListen(500);
            }
        }

        function startCall() {
            if (!getSpeechRecognitionCtor()) {
                setVisualState("idle", "Speech recognition isn't available here — use the text box below.");
                return;
            }
            callActive = true;
            isMuted = false;
            startListeningTurn();
        }

        function endCall() {
            callActive = false;
            isMuted = false;
            stopRecognition();
            stopAudioPlayback();
            setVisualState("idle", "Call ended.");
        }

        function toggleCall() {
            if (callActive) {
                endCall();
            } else {
                startCall();
            }
        }

        function interruptAndListen() {
            if (state === "speaking") {
                stopAudioPlayback();
                if (callActive && !isMuted) {
                    startListeningTurn();
                } else {
                    setVisualState("idle", "");
                }
                return;
            }
            if (!callActive) {
                startCall();
            } else if (isMuted) {
                isMuted = false;
                startListeningTurn();
            } else if (state === "listening") {
                endCall();
            }
        }

        function openPanel() {
            isOpen = true;
            if (panelEl) panelEl.classList.remove("hidden-btn");
            if (fabBtn) fabBtn.setAttribute("aria-expanded", "true");
        }

        function closePanel() {
            isOpen = false;
            if (panelEl) panelEl.classList.add("hidden-btn");
            if (fabBtn) fabBtn.setAttribute("aria-expanded", "false");
        }

        function resetConversation() {
            interactionId = null;
            stopAudioPlayback();
            if (transcriptLog) {
                transcriptLog.innerHTML = `<p class="voice-empty-hint">Tap <strong>Start Call</strong> or type below. Try: "What's on my schedule tomorrow?" or "Add gym at 9 PM Friday."</p>`;
            }
            setVisualState(callActive ? state : "idle", "Conversation reset.");
        }

        async function loadVoiceStatus() {
            try {
                const res = await fetch("/api/voice/status");
                if (!res.ok) return;
                const data = await res.json();
                serverTtsAvailable = Boolean(data.ttsConfigured);
                if (ttsModeBadge) {
                    const labels = {
                        piper: "Piper Voice",
                        kokoro: "Kokoro Voice",
                        openai: "Server Voice",
                        browser: "Browser Voice"
                    };
                    ttsModeBadge.textContent = labels[data.ttsProvider] || "Browser Voice";
                }
            } catch {}
        }

        if (fabBtn) {
            fabBtn.addEventListener("click", () => {
                if (isOpen) closePanel();
                else openPanel();
            });
        }
        if (closeBtn) closeBtn.addEventListener("click", closePanel);
        if (resetBtn) resetBtn.addEventListener("click", resetConversation);
        if (callToggleBtn) callToggleBtn.addEventListener("click", toggleCall);
        if (callOrbBtn) callOrbBtn.addEventListener("click", interruptAndListen);
        if (muteBtn) {
            muteBtn.addEventListener("click", () => {
                if (!callActive) return;
                isMuted = !isMuted;
                if (isMuted) {
                    stopRecognition();
                    setVisualState("idle", "Microphone muted.");
                } else {
                    startListeningTurn();
                }
            });
        }
        if (speakerBtn) {
            speakerBtn.addEventListener("click", () => {
                speakerEnabled = !speakerEnabled;
                if (!speakerEnabled) stopAudioPlayback();
                setVisualState(state);
            });
        }
        if (textForm && textInput) {
            textForm.addEventListener("submit", (e) => {
                e.preventDefault();
                const value = textInput.value.trim();
                if (!value) return;
                textInput.value = "";
                sendMessageToAssistant(value);
            });
        }

        setVisualState("idle", "");
        if (!isTestEnv) {
            loadVoiceStatus();
        }

        return {
            openPanel,
            closePanel,
            startCall,
            endCall,
            toggleCall,
            resetConversation,
            sendMessageToAssistant,
            getState: () => ({ isOpen, callActive, isMuted, speakerEnabled, state, interactionId })
        };
    }

    return { initVoiceAssistant };
});
