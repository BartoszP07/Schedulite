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
        const backdropEl = document.getElementById("voice-assistant-backdrop");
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
        let recognitionSessionId = 0;
        let audioCtx = null;
        let currentBufferSource = null;
        let playbackAudioEl = null;
        let currentAudio = null;
        let currentAudioUrl = null;
        let currentUtterance = null;
        let activeSpeechResolve = null;
        let speechWatchdogInterval = null;
        let silenceSubmitTimer = null;
        let ttsAbortController = null;
        let audioUnlocked = false;
        let speechPrimed = false;
        let restartTimer = null;
        let serverTtsAvailable = true;

        const SILENCE_SUBMIT_MS = 2200;
        const isIos = typeof navigator !== "undefined" && (
            /iPad|iPhone|iPod/.test(navigator.userAgent || "") ||
            (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
        );

        let silentUnlockUrl = null;

        // Build a 100% valid 50ms 16-bit 22050Hz mono PCM WAV Blob URL so iOS CoreAudio cleanly unlocks <audio>
        function getSilentWavUrl() {
            if (silentUnlockUrl) return silentUnlockUrl;
            if (typeof ArrayBuffer === "undefined" || typeof DataView === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
                return null;
            }
            const sampleRate = 22050;
            const numSamples = 1100; // 50ms of silence
            const dataSize = numSamples * 2;
            const buffer = new ArrayBuffer(44 + dataSize);
            const view = new DataView(buffer);
            const writeAscii = (offset, str) => {
                for (let i = 0; i < str.length; i++) {
                    view.setUint8(offset + i, str.charCodeAt(i));
                }
            };
            writeAscii(0, "RIFF");
            view.setUint32(4, 36 + dataSize, true);
            writeAscii(8, "WAVE");
            writeAscii(12, "fmt ");
            view.setUint32(16, 16, true); // PCM fmt chunk size = 16
            view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
            view.setUint16(22, 1, true);  // NumChannels = 1
            view.setUint32(24, sampleRate, true);
            view.setUint32(28, sampleRate * 2, true); // ByteRate
            view.setUint16(32, 2, true);  // BlockAlign
            view.setUint16(34, 16, true); // BitsPerSample
            writeAscii(36, "data");
            view.setUint32(40, dataSize, true);
            const blob = new Blob([buffer], { type: "audio/wav" });
            silentUnlockUrl = URL.createObjectURL(blob);
            return silentUnlockUrl;
        }

        function ensurePlaybackAudioEl() {
            if (!playbackAudioEl && typeof document !== "undefined") {
                const el = document.createElement("audio");
                el.preload = "auto";
                el.playsInline = true;
                el.setAttribute("playsinline", "");
                el.setAttribute("webkit-playsinline", "");
                el.style.display = "none";
                if (document.body) {
                    document.body.appendChild(el);
                }
                playbackAudioEl = el;
            }
            return playbackAudioEl;
        }

        function decodePcmWavToAudioBuffer(ctx, arrayBuffer) {
            if (!ctx || !arrayBuffer || arrayBuffer.byteLength < 44) return null;
            const view = new DataView(arrayBuffer);
            const readAscii = (offset, len) => {
                let s = "";
                for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
                return s;
            };
            if (readAscii(0, 4) !== "RIFF" || readAscii(8, 4) !== "WAVE") return null;

            let offset = 12;
            let audioFormat = 1;
            let numChannels = 1;
            let sampleRate = 22050;
            let bitsPerSample = 16;
            let dataOffset = -1;
            let dataSize = 0;

            while (offset + 8 <= view.byteLength) {
                const chunkId = readAscii(offset, 4);
                const chunkSize = view.getUint32(offset + 4, true);
                if (chunkId === "fmt " && offset + 24 <= view.byteLength) {
                    audioFormat = view.getUint16(offset + 8, true);
                    numChannels = view.getUint16(offset + 10, true);
                    sampleRate = view.getUint32(offset + 12, true);
                    bitsPerSample = view.getUint16(offset + 22, true);
                } else if (chunkId === "data") {
                    dataOffset = offset + 8;
                    dataSize = Math.min(chunkSize || (view.byteLength - dataOffset), view.byteLength - dataOffset);
                    break;
                }
                offset += 8 + chunkSize + (chunkSize % 2);
            }

            if (audioFormat !== 1 || bitsPerSample !== 16 || dataOffset < 0 || dataSize <= 0) {
                return null;
            }

            const bytesPerSample = 2;
            const frameCount = Math.floor(dataSize / (numChannels * bytesPerSample));
            if (frameCount <= 0) return null;

            const audioBuffer = ctx.createBuffer(numChannels, frameCount, sampleRate);
            for (let ch = 0; ch < numChannels; ch++) {
                const channelData = audioBuffer.getChannelData(ch);
                let bytePos = dataOffset + ch * bytesPerSample;
                const stride = numChannels * bytesPerSample;
                for (let i = 0; i < frameCount; i++) {
                    channelData[i] = view.getInt16(bytePos, true) / 32768;
                    bytePos += stride;
                }
            }
            return audioBuffer;
        }

        function sniffAudioMimeType(arrayBuffer, headerType) {
            const cleanHeader = String(headerType || "").toLowerCase().split(";")[0].trim();
            if (cleanHeader.startsWith("audio/")) return cleanHeader;
            if (arrayBuffer && arrayBuffer.byteLength >= 4) {
                const bytes = new Uint8Array(arrayBuffer, 0, 4);
                // "RIFF" -> WAV
                if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
                    return "audio/wav";
                }
                // "OggS" -> OGG
                if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
                    return "audio/ogg";
                }
            }
            return "audio/mpeg";
        }

        function getAudioContext() {
            if (typeof window === "undefined") return null;
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return null;
            if (!audioCtx) {
                audioCtx = new Ctx();
            }
            return audioCtx;
        }

        function suspendAudioContext() {
            if (audioCtx && audioCtx.state === "running" && typeof audioCtx.suspend === "function") {
                audioCtx.suspend().catch(() => {});
            }
        }

        function setIosAudioSessionType(type) {
            try {
                if (typeof navigator !== "undefined" && navigator.audioSession) {
                    navigator.audioSession.type = type;
                }
            } catch {}
        }

        function unlockIosAudio({ skipSpeechPrimer = false } = {}) {
            if (isTestEnv) return;

            // 1. Unlock Web Audio API AudioContext inside user gesture with a 1-sample silent buffer
            //    Note: iOS Safari puts AudioContext into "interrupted" during mic capture, so always resume if !== "running"
            const ctx = getAudioContext();
            if (ctx) {
                try {
                    if (ctx.state !== "running" && typeof ctx.resume === "function") {
                        ctx.resume().catch(() => {});
                    }
                    if (!audioUnlocked && typeof ctx.createBuffer === "function") {
                        const silentBuf = ctx.createBuffer(1, 1, 22050);
                        const src = ctx.createBufferSource();
                        src.buffer = silentBuf;
                        src.connect(ctx.destination);
                        src.start(0);
                    }
                } catch {}
            }

            // 2. Unlock persistent DOM HTMLAudioElement with a valid 50ms silent WAV (let it play to completion so iOS commits the gesture!)
            if (!audioUnlocked) {
                const audioEl = ensurePlaybackAudioEl();
                const unlockUrl = getSilentWavUrl();
                if (audioEl && unlockUrl) {
                    try {
                        audioEl.src = unlockUrl;
                        audioEl.muted = false;
                        audioEl.volume = 0.01;
                        const playPromise = audioEl.play();
                        if (playPromise && typeof playPromise.then === "function") {
                            playPromise.then(() => {
                                audioUnlocked = true;
                            }).catch(() => {
                                audioUnlocked = false;
                            });
                        } else {
                            audioUnlocked = true;
                        }
                    } catch {
                        audioUnlocked = false;
                    }
                }
            }

            // 3. Prime iOS Safari speechSynthesis inside a user gesture (can run later if server TTS ever falls back)
            if (!skipSpeechPrimer && !speechPrimed && typeof window !== "undefined" && window.speechSynthesis && typeof SpeechSynthesisUtterance !== "undefined") {
                speechPrimed = true;
                try {
                    const primer = new SpeechSynthesisUtterance("");
                    primer.volume = 0;
                    primer.lang = "en-GB";
                    window.speechSynthesis.speak(primer);
                } catch {}
            }
        }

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
                    idle: callActive ? (isMuted ? "Muted" : "Active") : "Ready",
                    listening: "Listening...",
                    thinking: "Thinking...",
                    speaking: "Speaking..."
                };
                statusBadge.textContent = labels[nextState] || "Ready";
            }
            if (callOrbLabel) {
                if (!callActive && nextState === "idle") {
                    callOrbLabel.textContent = "Tap to Speak";
                } else if (nextState === "listening") {
                    callOrbLabel.textContent = "Listening";
                } else if (nextState === "thinking") {
                    callOrbLabel.textContent = "Thinking";
                } else if (nextState === "speaking") {
                    callOrbLabel.textContent = "Tap to Interrupt";
                } else if (isMuted) {
                    callOrbLabel.textContent = "Muted";
                } else {
                    callOrbLabel.textContent = "Active";
                }
            }
            if (callToggleBtn) {
                callToggleBtn.textContent = callActive ? "Stop" : "Listen";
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
            if (ttsAbortController) {
                try {
                    ttsAbortController.abort();
                } catch {}
                ttsAbortController = null;
            }
            if (speechWatchdogInterval) {
                clearInterval(speechWatchdogInterval);
                speechWatchdogInterval = null;
            }
            if (currentBufferSource) {
                try {
                    currentBufferSource.onended = null;
                    currentBufferSource.stop(0);
                    currentBufferSource.disconnect();
                } catch {}
                currentBufferSource = null;
            }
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
            if (currentUtterance) {
                currentUtterance.onend = null;
                currentUtterance.onerror = null;
                currentUtterance = null;
            }
            if (typeof window !== "undefined" && window.speechSynthesis) {
                try {
                    window.speechSynthesis.cancel();
                } catch {}
            }
            if (activeSpeechResolve) {
                const done = activeSpeechResolve;
                activeSpeechResolve = null;
                done();
            }
        }

        function stopRecognition() {
            recognitionSessionId += 1;
            if (silenceSubmitTimer) {
                clearTimeout(silenceSubmitTimer);
                silenceSubmitTimer = null;
            }
            if (restartTimer) {
                clearTimeout(restartTimer);
                restartTimer = null;
            }
            if (recognition) {
                const oldRec = recognition;
                recognition = null;
                try {
                    oldRec.onstart = null;
                    oldRec.onresult = null;
                    oldRec.onerror = null;
                    oldRec.onend = null;
                    // On iOS Safari, abort() can wedge subsequent SpeechRecognition sessions; stop() releases the mic cleanly
                    if (isIos && typeof oldRec.stop === "function") {
                        oldRec.stop();
                    } else if (typeof oldRec.abort === "function") {
                        oldRec.abort();
                    } else if (typeof oldRec.stop === "function") {
                        oldRec.stop();
                    }
                } catch {}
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

        function pickBestBrowserVoice(synth) {
            if (!synth || typeof synth.getVoices !== "function") return null;
            const voices = synth.getVoices() || [];
            if (!voices.length) return null;

            const scoreVoice = (v) => {
                const name = String(v.name || "").toLowerCase();
                const lang = String(v.lang || "").toLowerCase();
                let score = 0;

                if (lang === "en-gb") score += 40;
                else if (lang.startsWith("en-gb")) score += 35;
                else if (lang === "en-us") score += 20;
                else if (lang.startsWith("en")) score += 15;
                else return -100;

                // Strongly prefer modern neural/natural voices over legacy robotic SAPI voices
                if (name.includes("natural") || name.includes("neural")) score += 60;
                if (name.includes("premium") || name.includes("enhanced")) score += 50;
                if (name.includes("google uk english") || name.includes("google us english")) score += 45;
                if (name.includes("siri") || name.includes("libby") || name.includes("sonia") || name.includes("ryan") || name.includes("serena") || name.includes("daniel") || name.includes("samantha")) {
                    score += 30;
                }
                if (name.includes("online")) score += 20;
                if (name.includes("espeak") || name.includes("compact")) score -= 40;
                return score;
            };

            let best = null;
            let bestScore = -999;
            for (const voice of voices) {
                const s = scoreVoice(voice);
                if (s > bestScore) {
                    bestScore = s;
                    best = voice;
                }
            }
            return bestScore > 0 ? best : null;
        }

        function speakWithBrowserFallback(text) {
            return new Promise((resolve) => {
                if (typeof window === "undefined" || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
                    resolve();
                    return;
                }

                let settled = false;
                let sawSpeaking = false;
                const startedAt = Date.now();
                const maxDurationMs = Math.max(8000, Math.min(45000, text.length * 140));

                const finish = () => {
                    if (settled) return;
                    settled = true;
                    if (speechWatchdogInterval) {
                        clearInterval(speechWatchdogInterval);
                        speechWatchdogInterval = null;
                    }
                    if (currentUtterance) {
                        currentUtterance.onend = null;
                        currentUtterance.onerror = null;
                        currentUtterance = null;
                    }
                    if (activeSpeechResolve === finish) {
                        activeSpeechResolve = null;
                    }
                    resolve();
                };

                activeSpeechResolve = finish;

                try {
                    const synth = window.speechSynthesis;
                    const startUtterance = () => {
                        if (settled) return;
                        const utterance = new SpeechSynthesisUtterance(text);
                        utterance.lang = "en-GB";
                        utterance.rate = 1.02;
                        utterance.volume = 1;
                        const preferred = pickBestBrowserVoice(synth);
                        if (preferred) {
                            utterance.voice = preferred;
                            utterance.lang = preferred.lang || "en-GB";
                        }
                        utterance.onstart = () => {
                            sawSpeaking = true;
                        };
                        utterance.onend = finish;
                        utterance.onerror = finish;
                        // Keep a strong reference so Chromium/Safari doesn't GC the utterance before onend fires
                        currentUtterance = utterance;
                        if (synth.paused && typeof synth.resume === "function") {
                            synth.resume();
                        }
                        synth.speak(utterance);
                    };

                    if (synth.speaking || synth.pending) {
                        synth.cancel();
                        // Small delay prevents iOS Safari from swallowing an utterance queued immediately after cancel()
                        setTimeout(startUtterance, 60);
                    } else {
                        startUtterance();
                    }

                    // Watchdog for Chromium/Safari cases where speech finishes without firing onend
                    speechWatchdogInterval = setInterval(() => {
                        const elapsed = Date.now() - startedAt;
                        if (synth.speaking) {
                            sawSpeaking = true;
                        }
                        if ((sawSpeaking && !synth.speaking && !synth.pending) || (!sawSpeaking && elapsed > 2500 && !synth.speaking && !synth.pending) || elapsed > maxDurationMs) {
                            finish();
                        }
                    }, 200);
                } catch {
                    finish();
                }
            });
        }

        async function speakText(text) {
            if (!speakerEnabled || !text) return;
            stopAudioPlayback();
            setVisualState("speaking", serverTtsAvailable ? "Generating voice..." : "Speaking...");

            try {
                if (serverTtsAvailable) {
                    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
                    ttsAbortController = controller;
                    try {
                        const res = await fetch("/api/voice/tts", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ text }),
                            signal: controller ? controller.signal : undefined
                        });

                        if (controller && controller.signal.aborted) {
                            return;
                        }

                        if (res.ok) {
                            const arrayBuffer = await res.arrayBuffer();
                            if (controller && controller.signal.aborted) {
                                return;
                            }
                            setVisualState("speaking", "Speaking...");

                            // Set iOS audioSession to playback so audio plays cleanly (even if hardware Silent switch is on)
                            setIosAudioSessionType("playback");
                            const mimeType = sniffAudioMimeType(arrayBuffer, res.headers.get("content-type"));
                            let played = false;
                            const debugReasons = [];

                            // On iOS Safari, prefer the unlocked DOM <audio> element first (plays through speaker even on Silent mode
                            // and survives SpeechRecognition microphone interruptions reliably); use Web Audio API first on desktop.
                            const tryHtmlAudio = async () => {
                                const audio = ensurePlaybackAudioEl();
                                if (!audio) {
                                    debugReasons.push("html:no-el");
                                    return false;
                                }
                                const blob = new Blob([arrayBuffer], { type: mimeType });
                                if (currentAudioUrl && typeof URL !== "undefined" && URL.revokeObjectURL) {
                                    URL.revokeObjectURL(currentAudioUrl);
                                }
                                currentAudioUrl = URL.createObjectURL(blob);
                                return await new Promise((resolve) => {
                                    let done = false;
                                    const finish = (ok, reason) => {
                                        if (done) return;
                                        done = true;
                                        if (!ok && reason) debugReasons.push(`html:${reason}`);
                                        audio.onended = null;
                                        audio.onerror = null;
                                        resolve(ok);
                                    };
                                    activeSpeechResolve = () => finish(true);
                                    currentAudio = audio;
                                    audio.muted = false;
                                    audio.volume = 1;
                                    audio.onended = () => finish(true);
                                    audio.onerror = () => finish(false, `err-${audio.error ? audio.error.code : "unknown"}`);
                                    audio.src = currentAudioUrl;
                                    const playPromise = audio.play();
                                    if (playPromise && typeof playPromise.catch === "function") {
                                        playPromise.catch((e) => finish(false, (e && e.name) || "play-rejected"));
                                    }
                                });
                            };

                            const tryWebAudio = async () => {
                                const ctx = getAudioContext();
                                if (!ctx || typeof ctx.decodeAudioData !== "function") {
                                    debugReasons.push("web:no-ctx");
                                    return false;
                                }
                                try {
                                    if (ctx.state !== "running" && typeof ctx.resume === "function") {
                                        await ctx.resume();
                                    }
                                    if (ctx.state !== "running") {
                                        debugReasons.push(`web:state-${ctx.state}`);
                                        return false;
                                    }
                                    let decoded = decodePcmWavToAudioBuffer(ctx, arrayBuffer);
                                    if (!decoded) {
                                        decoded = await new Promise((resolve, reject) => {
                                            const p = ctx.decodeAudioData(arrayBuffer.slice(0), resolve, reject);
                                            if (p && typeof p.then === "function") {
                                                p.then(resolve, reject);
                                            }
                                        });
                                    }
                                    if (controller && controller.signal.aborted) {
                                        return true;
                                    }
                                    return await new Promise((resolve) => {
                                        activeSpeechResolve = () => resolve(true);
                                        const source = ctx.createBufferSource();
                                        source.buffer = decoded;
                                        source.connect(ctx.destination);
                                        currentBufferSource = source;
                                        source.onended = () => {
                                            if (currentBufferSource === source) {
                                                currentBufferSource = null;
                                            }
                                            resolve(true);
                                        };
                                        source.start(0);
                                    });
                                } catch (e) {
                                    debugReasons.push(`web:${(e && e.name) || "decode-err"}`);
                                    return false;
                                }
                            };

                            if (isIos) {
                                played = await tryHtmlAudio();
                                if (!played) played = await tryWebAudio();
                            } else {
                                played = await tryWebAudio();
                                if (!played) played = await tryHtmlAudio();
                            }

                            stopAudioPlayback();
                            if (played) return;
                            if (debugReasons.length > 0 && liveCaptionEl) {
                                liveCaptionEl.textContent = `Fallback (${debugReasons.join(", ")})`;
                            }
                        }

                        if (res.status === 503) {
                            serverTtsAvailable = false;
                            if (ttsModeBadge) ttsModeBadge.textContent = "Browser Voice";
                        }
                    } catch (err) {
                        if (err && err.name === "AbortError") {
                            return;
                        }
                        serverTtsAvailable = false;
                        if (ttsModeBadge) ttsModeBadge.textContent = "Browser Voice";
                    } finally {
                        if (ttsAbortController === controller) {
                            ttsAbortController = null;
                        }
                    }
                }

                if (!speakerEnabled) return;
                if (ttsModeBadge && serverTtsAvailable) {
                    ttsModeBadge.textContent = "Browser Voice";
                }
                const existingCaption = liveCaptionEl ? liveCaptionEl.textContent : "";
                setVisualState("speaking", existingCaption.startsWith("Fallback (") ? existingCaption : "Speaking...");
                await speakWithBrowserFallback(text);
            } finally {
                if (state === "speaking") {
                    setVisualState("idle", "");
                }
            }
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

                if (callActive && !isMuted && !isIos) {
                    scheduleNextListen(350);
                } else if (isIos) {
                    // iOS Safari requires a fresh user tap to re-acquire the mic after audio playback
                    callActive = false;
                    setVisualState("idle", "Tap mic to reply");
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
            const mySessionId = recognitionSessionId;
            const rec = new SpeechRecognitionCtor();
            rec.lang = "en-GB";
            // iOS Safari's WebKit SpeechRecognition wedges on subsequent turns when continuous=true
            rec.continuous = !isIos;
            rec.interimResults = true;
            rec.maxAlternatives = 1;

            let accumulatedFinal = "";
            let latestInterim = "";
            let handledResult = false;

            const submitBufferedSpeech = () => {
                if (handledResult || mySessionId !== recognitionSessionId) return;
                const spoken = `${accumulatedFinal} ${latestInterim}`.trim();
                if (!spoken) return;
                handledResult = true;
                stopRecognition();
                sendMessageToAssistant(spoken);
            };

            const resetSilenceTimer = () => {
                if (silenceSubmitTimer) clearTimeout(silenceSubmitTimer);
                silenceSubmitTimer = setTimeout(() => {
                    silenceSubmitTimer = null;
                    submitBufferedSpeech();
                }, SILENCE_SUBMIT_MS);
            };

            rec.onstart = () => {
                if (mySessionId !== recognitionSessionId) return;
                setVisualState("listening", "Speak now...");
            };

            rec.onresult = (event) => {
                if (mySessionId !== recognitionSessionId) return;
                let interim = "";
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const transcript = event.results[i][0]?.transcript || "";
                    if (event.results[i].isFinal) {
                        accumulatedFinal = `${accumulatedFinal} ${transcript}`.trim();
                    } else {
                        interim += transcript;
                    }
                }
                latestInterim = interim.trim();
                const preview = `${accumulatedFinal} ${latestInterim}`.trim();
                if (preview) {
                    if (liveCaptionEl) {
                        liveCaptionEl.textContent = `"${preview}"`;
                    }
                    // Wait for a full pause (SILENCE_SUBMIT_MS) before sending so brief mid-sentence pauses don't cut off
                    resetSilenceTimer();
                }
            };

            rec.onerror = (event) => {
                if (mySessionId !== recognitionSessionId) return;
                if (event.error === "no-speech" && callActive && !isMuted) {
                    if (accumulatedFinal || latestInterim) {
                        submitBufferedSpeech();
                    } else {
                        scheduleNextListen(350);
                    }
                    return;
                }
                if (event.error === "not-allowed" || event.error === "service-not-allowed") {
                    callActive = false;
                    setVisualState("idle", "Microphone permission denied.");
                    return;
                }
                if (callActive && !isMuted && state === "listening") {
                    if (accumulatedFinal || latestInterim) {
                        submitBufferedSpeech();
                    } else {
                        scheduleNextListen(600);
                    }
                }
            };

            rec.onend = () => {
                if (mySessionId !== recognitionSessionId || handledResult) return;
                if (accumulatedFinal || latestInterim) {
                    if (silenceSubmitTimer) {
                        clearTimeout(silenceSubmitTimer);
                        silenceSubmitTimer = null;
                    }
                    submitBufferedSpeech();
                    return;
                }
                if (callActive && !isMuted && state === "listening") {
                    scheduleNextListen(isIos ? 450 : 300);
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
            setIosAudioSessionType("play-and-record");
            // On iOS, skip speechSynthesis primer when starting the mic so WebKit doesn't steal the audio session from SFSpeechRecognizer
            unlockIosAudio({ skipSpeechPrimer: isIos && serverTtsAvailable });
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
            setVisualState("idle", "Stopped.");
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
            if (typeof document !== "undefined" && document.body) {
                document.body.classList.add("voice-assistant-open");
            }
        }

        function closePanel() {
            isOpen = false;
            if (panelEl) panelEl.classList.add("hidden-btn");
            if (fabBtn) fabBtn.setAttribute("aria-expanded", "false");
            if (typeof document !== "undefined" && document.body) {
                document.body.classList.remove("voice-assistant-open");
            }
        }

        function resetConversation() {
            interactionId = null;
            stopAudioPlayback();
            if (transcriptLog) {
                transcriptLog.innerHTML = `<p class="voice-empty-hint">Tap <strong>Listen</strong> or type below. Try: "What's on my schedule tomorrow?" or "Add gym at 9 PM Friday."</p>`;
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
                        edge: "Edge Neural",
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
                // Unlock iOS audio right when opening the drawer (before mic starts, so there's zero mic contention!)
                unlockIosAudio();
                if (isOpen) closePanel();
                else openPanel();
            });
        }
        if (closeBtn) closeBtn.addEventListener("click", closePanel);
        if (backdropEl) backdropEl.addEventListener("click", closePanel);
        if (typeof document !== "undefined") {
            document.addEventListener("keydown", (event) => {
                if (event.key === "Escape" && isOpen) {
                    closePanel();
                }
            });
        }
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
                unlockIosAudio();
                speakerEnabled = !speakerEnabled;
                if (!speakerEnabled) stopAudioPlayback();
                setVisualState(state);
            });
        }
        if (textForm && textInput) {
            textForm.addEventListener("submit", (e) => {
                e.preventDefault();
                unlockIosAudio();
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
