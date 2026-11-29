(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.googleSync = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initGoogleSync({ utils, onTasksSynced }) {
        const { isTestEnv, TASK_COLOUR_PRESETS } = utils;

        // Google Calendar & Gmail controls
        const googleCalendarBtn = document.getElementById("google-calendar-btn");
        const googleReauthBtn = document.getElementById("google-reauth-btn");
        const syncGmailBtn = document.getElementById("sync-gmail-btn");

        function setGoogleButtonConnected(hasGmailScope = true, hasCalendarListScope = true) {
            if (!googleCalendarBtn) return;
            googleCalendarBtn.classList.remove("expired");
            googleCalendarBtn.classList.add("connected");
            googleCalendarBtn.textContent = "Google Connected";
            googleCalendarBtn.removeAttribute("href");
            googleCalendarBtn.setAttribute("aria-disabled", "true");

            if (googleReauthBtn) {
                googleReauthBtn.classList.remove("hidden-btn");
                if (!hasGmailScope && !hasCalendarListScope) {
                    googleReauthBtn.textContent = "Update Google Permissions";
                    googleReauthBtn.title = "Click to grant Gmail and full Calendar list access";
                    googleReauthBtn.classList.add("needs-attention");
                } else if (!hasCalendarListScope) {
                    googleReauthBtn.textContent = "Enable All Calendars";
                    googleReauthBtn.title = "Click to let Schedulite read subscribed/secondary Google Calendars (like your university timetable)";
                    googleReauthBtn.classList.add("needs-attention");
                } else if (!hasGmailScope) {
                    googleReauthBtn.textContent = "Enable Gmail Access";
                    googleReauthBtn.title = "Click to grant Gmail permission for email scanning";
                    googleReauthBtn.classList.add("needs-attention");
                } else {
                    googleReauthBtn.textContent = "Re-authenticate";
                    googleReauthBtn.title = "Re-authenticate Google token";
                    googleReauthBtn.classList.remove("needs-attention");
                }
            }

            if (syncGmailBtn) {
                syncGmailBtn.classList.remove("hidden-btn");
                syncGmailBtn.dataset.hasGmailScope = String(hasGmailScope);
                if (!hasGmailScope) {
                    syncGmailBtn.title = "Gmail access not granted yet. Click 'Enable Gmail Access' first.";
                } else {
                    syncGmailBtn.title = "Scan recent emails for deadlines and events";
                }
            }
        }

        function setGoogleButtonExpired() {
            if (!googleCalendarBtn) return;
            googleCalendarBtn.classList.remove("connected");
            googleCalendarBtn.classList.add("expired");
            googleCalendarBtn.textContent = "Google Token Expired — Re-authenticate";
            googleCalendarBtn.setAttribute("href", "/api/auth/google?reauth=1");
            googleCalendarBtn.removeAttribute("aria-disabled");

            if (googleReauthBtn) {
                googleReauthBtn.classList.add("hidden-btn");
            }
            if (syncGmailBtn) {
                syncGmailBtn.classList.add("hidden-btn");
            }
        }

        function setGoogleButtonDisconnected() {
            if (!googleCalendarBtn) return;
            googleCalendarBtn.classList.remove("connected", "expired");
            googleCalendarBtn.textContent = "Connect Google Calendar";
            googleCalendarBtn.setAttribute("href", "/api/auth/google");
            googleCalendarBtn.removeAttribute("aria-disabled");

            if (googleReauthBtn) {
                googleReauthBtn.classList.add("hidden-btn");
            }
            if (syncGmailBtn) {
                syncGmailBtn.classList.add("hidden-btn");
            }
        }

        if (googleCalendarBtn) {
            googleCalendarBtn.addEventListener("click", (event) => {
                if (googleCalendarBtn.classList.contains("connected")) {
                    event.preventDefault();
                }
            });
        }

        if (syncGmailBtn) {
            syncGmailBtn.addEventListener("click", async () => {
                if (syncGmailBtn.dataset.hasGmailScope === "false") {
                    alert("Gmail permission needed:\n\nPlease click 'Enable Gmail Access' in the top bar to authorize Schedulite to scan your emails.");
                    if (googleReauthBtn) {
                        googleReauthBtn.classList.add("needs-attention");
                    }
                    return;
                }

                if (syncGmailBtn.classList.contains("syncing")) return;
                syncGmailBtn.classList.add("syncing");
                const originalText = syncGmailBtn.textContent;
                syncGmailBtn.textContent = "Scanning...";

                try {
                    const response = await fetch("/api/gmail/sync", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" }
                    });
                    const data = await response.json();

                    if (!data.success) {
                        console.error("Gmail sync failed:", data);
                        if (data.needsReauth) {
                            alert("Gmail permission needed:\n\n" + (data.reason || "Please click 'Enable Gmail Access' to connect your inbox."));
                            setGoogleButtonConnected(false);
                        } else {
                            alert("Email scan issue:\n\n" + (data.reason || data.error || "Failed to scan emails."));
                        }
                        syncGmailBtn.textContent = "Sync Failed";
                        setTimeout(() => {
                            syncGmailBtn.textContent = originalText;
                        }, 3000);
                    } else if (data.scheduled > 0 || data.updated > 0 || data.deleted > 0) {
                        const summaryParts = [];
                        if (data.scheduled > 0) summaryParts.push(`+${data.scheduled} added`);
                        if (data.updated > 0) summaryParts.push(`${data.updated} updated`);
                        if (data.deleted > 0) summaryParts.push(`${data.deleted} removed`);
                        syncGmailBtn.textContent = `✓ ${summaryParts.join(", ")}`;
                        if (typeof onTasksSynced === "function") {
                            await onTasksSynced();
                        }
                        setTimeout(() => {
                            syncGmailBtn.textContent = originalText;
                        }, 4000);
                    } else {
                        syncGmailBtn.textContent = `✓ Up to Date (${data.scanned || 0} checked)`;
                        setTimeout(() => {
                            syncGmailBtn.textContent = originalText;
                        }, 3000);
                    }
                } catch (err) {
                    console.error("Error syncing Gmail:", err);
                    alert("Network error: Could not reach server to sync emails.");
                    syncGmailBtn.textContent = "Sync Error";
                    setTimeout(() => {
                        syncGmailBtn.textContent = originalText;
                    }, 3000);
                } finally {
                    syncGmailBtn.classList.remove("syncing");
                }
            });
        }

        async function checkGoogleConnectionStatus() {
            const urlParams = new URLSearchParams(window.location.search);
            if (urlParams.get("google") === "connected") {
                window.history.replaceState({}, document.title, window.location.pathname);
            }

            try {
                const response = await fetch("/api/auth/google/status");
                if (!response.ok) return;
                const data = await response.json();
                if (data.expired) {
                    setGoogleButtonExpired();
                } else if (data.connected) {
                    setGoogleButtonConnected(data.hasGmailScope === true, data.hasCalendarListScope !== false);
                } else {
                    setGoogleButtonDisconnected();
                }
            } catch (error) {
                console.error("Error checking Google connection status:", error);
            }
        }

        if (!isTestEnv) {
            checkGoogleConnectionStatus();
        }

        // Email AI & Category Rules Settings Modal
        const emailSettingsBtn = document.getElementById("email-settings-btn");
        const emailSettingsBackdrop = document.getElementById("email-settings-backdrop");
        const closeSettingsModalBtn = document.getElementById("close-settings-modal-btn");
        const cancelSettingsBtn = document.getElementById("cancel-settings-btn");
        const saveSettingsBtn = document.getElementById("save-settings-btn");
        const autoSyncIntervalSelect = document.getElementById("auto-sync-interval-select");
        const categoryRulesContainer = document.getElementById("category-rules-container");

        async function openEmailSettingsModal() {
            if (!emailSettingsBackdrop) return;
            emailSettingsBackdrop.classList.add("open");

            try {
                const res = await fetch("/api/email-categories");
                if (!res.ok) return;
                const data = await res.json();

                if (autoSyncIntervalSelect && data.autoSyncInterval !== undefined) {
                    autoSyncIntervalSelect.value = String(data.autoSyncInterval);
                }

                if (categoryRulesContainer && Array.isArray(data.categories)) {
                    categoryRulesContainer.innerHTML = "";

                    data.categories.forEach((cat) => {
                        const card = document.createElement("div");
                        card.className = "category-rule-card";
                        card.dataset.categoryKey = cat.category_key;
                        card.dataset.selectedColour = cat.colour || "#4285f4";

                        const top = document.createElement("div");
                        top.className = "category-rule-top";

                        const info = document.createElement("div");
                        info.innerHTML = `<span class="category-rule-label">${cat.label}</span><br><span class="category-rule-desc">${cat.description}</span>`;
                        top.appendChild(info);

                        const swatchesHolder = document.createElement("div");
                        swatchesHolder.className = "category-rule-swatches";

                        TASK_COLOUR_PRESETS.forEach((preset) => {
                            const btn = document.createElement("button");
                            btn.type = "button";
                            btn.className = "colour-swatch";
                            btn.dataset.colour = preset.hex.toLowerCase();
                            btn.style.backgroundColor = preset.hex;
                            btn.title = preset.name;
                            btn.setAttribute("aria-label", `${preset.name} swatch`);

                            if (preset.hex.toLowerCase() === (cat.colour || "").toLowerCase()) {
                                btn.classList.add("selected");
                            }

                            btn.addEventListener("click", () => {
                                swatchesHolder.querySelectorAll(".colour-swatch").forEach((s) => s.classList.remove("selected"));
                                btn.classList.add("selected");
                                card.dataset.selectedColour = preset.hex;
                            });

                            swatchesHolder.appendChild(btn);
                        });

                        card.appendChild(top);
                        card.appendChild(swatchesHolder);
                        categoryRulesContainer.appendChild(card);
                    });
                }
            } catch (err) {
                console.error("Error loading email categories:", err);
            }
        }

        function closeEmailSettingsModal() {
            if (emailSettingsBackdrop) {
                emailSettingsBackdrop.classList.remove("open");
            }
        }

        async function saveEmailSettings() {
            if (!saveSettingsBtn || !categoryRulesContainer) return;
            const cards = Array.from(categoryRulesContainer.querySelectorAll(".category-rule-card"));
            const categories = cards.map((c) => ({
                category_key: c.dataset.categoryKey,
                colour: c.dataset.selectedColour
            }));
            const autoSyncInterval = autoSyncIntervalSelect ? Number(autoSyncIntervalSelect.value) : 15;

            const originalText = saveSettingsBtn.textContent;
            saveSettingsBtn.textContent = "Saving...";

            try {
                const res = await fetch("/api/email-categories", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ categories, autoSyncInterval })
                });
                if (res.ok) {
                    saveSettingsBtn.textContent = "✓ Saved!";
                    setTimeout(() => {
                        saveSettingsBtn.textContent = originalText;
                        closeEmailSettingsModal();
                    }, 600);
                } else {
                    saveSettingsBtn.textContent = "Error";
                    setTimeout(() => {
                        saveSettingsBtn.textContent = originalText;
                    }, 1500);
                }
            } catch (err) {
                console.error("Error saving email settings:", err);
                saveSettingsBtn.textContent = "Error";
                setTimeout(() => {
                    saveSettingsBtn.textContent = originalText;
                }, 1500);
            }
        }

        if (emailSettingsBtn) {
            emailSettingsBtn.addEventListener("click", openEmailSettingsModal);
        }
        if (closeSettingsModalBtn) {
            closeSettingsModalBtn.addEventListener("click", closeEmailSettingsModal);
        }
        if (cancelSettingsBtn) {
            cancelSettingsBtn.addEventListener("click", closeEmailSettingsModal);
        }
        if (saveSettingsBtn) {
            saveSettingsBtn.addEventListener("click", saveEmailSettings);
        }
        if (emailSettingsBackdrop) {
            emailSettingsBackdrop.addEventListener("click", (e) => {
                if (e.target === emailSettingsBackdrop) {
                    closeEmailSettingsModal();
                }
            });
        }
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && emailSettingsBackdrop && emailSettingsBackdrop.classList.contains("open")) {
                closeEmailSettingsModal();
            }
        });

        return {
            setGoogleButtonConnected,
            setGoogleButtonExpired,
            setGoogleButtonDisconnected,
            checkGoogleConnectionStatus,
            openEmailSettingsModal,
            closeEmailSettingsModal
        };
    }

    return { initGoogleSync };
});
