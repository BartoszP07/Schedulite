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

        // Google Calendar & Gmail controls + Header Menu
        const headerMenuWrapper = document.getElementById("header-menu-wrapper");
        const headerMenuBtn = document.getElementById("header-menu-btn");
        const headerMenuPanel = document.getElementById("header-menu-panel");
        const headerStatusDot = document.getElementById("header-status-dot");
        const googleCalendarBtn = document.getElementById("google-calendar-btn");
        const googleReauthBtn = document.getElementById("google-reauth-btn");
        const syncGmailBtn = document.getElementById("sync-gmail-btn");

        function updateHeaderStatusIndicator(state) {
            if (headerStatusDot) {
                headerStatusDot.classList.remove("status-connected", "status-attention", "status-expired");
                if (state === "connected") {
                    headerStatusDot.classList.add("status-connected");
                } else if (state === "attention") {
                    headerStatusDot.classList.add("status-attention");
                } else if (state === "expired") {
                    headerStatusDot.classList.add("status-expired");
                }
            }
            if (headerMenuBtn) {
                const needsAttention = state === "attention" || state === "expired";
                headerMenuBtn.classList.toggle("needs-attention", needsAttention);
                if (state === "expired") {
                    headerMenuBtn.title = "Google token expired — open menu to re-authenticate";
                } else if (state === "attention") {
                    headerMenuBtn.title = "Google permissions need attention — open menu";
                } else if (state === "connected") {
                    headerMenuBtn.title = "Google connected — theme, email rules & sync";
                } else {
                    headerMenuBtn.title = "Theme, email rules & Google sync";
                }
            }
        }

        function isHeaderMenuOpen() {
            return Boolean(headerMenuPanel && !headerMenuPanel.classList.contains("hidden-btn"));
        }

        function openHeaderMenu() {
            if (!headerMenuPanel) return;
            headerMenuPanel.classList.remove("hidden-btn");
            if (headerMenuWrapper) headerMenuWrapper.classList.add("menu-open");
            if (headerMenuBtn) headerMenuBtn.setAttribute("aria-expanded", "true");
        }

        function closeHeaderMenu() {
            if (!headerMenuPanel) return;
            headerMenuPanel.classList.add("hidden-btn");
            if (headerMenuWrapper) headerMenuWrapper.classList.remove("menu-open");
            if (headerMenuBtn) headerMenuBtn.setAttribute("aria-expanded", "false");
        }

        function toggleHeaderMenu() {
            if (isHeaderMenuOpen()) {
                closeHeaderMenu();
            } else {
                openHeaderMenu();
            }
        }

        if (headerMenuBtn) {
            headerMenuBtn.addEventListener("click", (event) => {
                event.stopPropagation();
                toggleHeaderMenu();
            });
        }

        document.addEventListener("click", (event) => {
            if (isHeaderMenuOpen() && headerMenuWrapper && !headerMenuWrapper.contains(event.target)) {
                closeHeaderMenu();
            }
        });

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && isHeaderMenuOpen()) {
                closeHeaderMenu();
                if (headerMenuBtn) headerMenuBtn.focus();
            }
        });

        function setGoogleButtonConnected(hasGmailScope = true, hasCalendarListScope = true) {
            if (!googleCalendarBtn) return;
            googleCalendarBtn.classList.remove("expired");
            googleCalendarBtn.classList.add("connected");
            googleCalendarBtn.textContent = "Google Connected";
            googleCalendarBtn.removeAttribute("href");
            googleCalendarBtn.setAttribute("aria-disabled", "true");

            const needsPermissions = !hasGmailScope || !hasCalendarListScope;
            updateHeaderStatusIndicator(needsPermissions ? "attention" : "connected");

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

            updateHeaderStatusIndicator("expired");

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

            updateHeaderStatusIndicator("disconnected");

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
        const addCategoryRuleBtn = document.getElementById("add-category-rule-btn");
        const resetCategoryRulesBtn = document.getElementById("reset-category-rules-btn");
        const autoSyncIntervalSelect = document.getElementById("auto-sync-interval-select");
        const categoryRulesContainer = document.getElementById("category-rules-container");
        const categoryRulesError = document.getElementById("category-rules-error");

        function clearCategoryRulesError() {
            if (categoryRulesError) {
                categoryRulesError.textContent = "";
                categoryRulesError.classList.add("hidden-btn");
            }
        }

        function showCategoryRulesError(message) {
            if (categoryRulesError) {
                categoryRulesError.textContent = message;
                categoryRulesError.classList.remove("hidden-btn");
            }
        }

        function syncCategoryRulesEmptyState() {
            if (!categoryRulesContainer) return;
            const hasCards = categoryRulesContainer.querySelectorAll(".category-rule-card").length > 0;
            const existingEmpty = categoryRulesContainer.querySelector(".category-rules-empty");
            if (!hasCards && !existingEmpty) {
                const empty = document.createElement("p");
                empty.className = "category-rules-empty";
                empty.textContent = "No colour rules yet — events will default to Blue. Click '+ Add Rule' to create one.";
                categoryRulesContainer.appendChild(empty);
            } else if (hasCards && existingEmpty) {
                existingEmpty.remove();
            }
        }

        function createCategoryRuleCard(cat = {}) {
            const selectedColour = (cat.colour || "#4285f4").toLowerCase();
            const card = document.createElement("div");
            card.className = "category-rule-card";
            card.dataset.categoryKey = cat.category_key || "";
            card.dataset.selectedColour = selectedColour;

            const top = document.createElement("div");
            top.className = "category-rule-top";

            const fields = document.createElement("div");
            fields.className = "category-rule-fields";

            const labelInput = document.createElement("input");
            labelInput.type = "text";
            labelInput.className = "category-rule-label-input";
            labelInput.value = cat.label || "";
            labelInput.placeholder = "Rule name (e.g. Gym & Fitness)";
            labelInput.maxLength = 80;
            labelInput.setAttribute("aria-label", "Rule name");
            labelInput.addEventListener("input", () => {
                labelInput.classList.remove("input-error");
                clearCategoryRulesError();
            });

            const descInput = document.createElement("input");
            descInput.type = "text";
            descInput.className = "category-rule-desc-input";
            descInput.value = cat.description || "";
            descInput.placeholder = "Keywords / examples (e.g. gym bookings, flights, society)";
            descInput.maxLength = 240;
            descInput.setAttribute("aria-label", "Rule description");

            fields.appendChild(labelInput);
            fields.appendChild(descInput);

            const deleteBtn = document.createElement("button");
            deleteBtn.type = "button";
            deleteBtn.className = "delete-category-rule-btn";
            deleteBtn.textContent = "✕";
            deleteBtn.title = "Delete rule";
            deleteBtn.setAttribute("aria-label", `Delete ${cat.label || "colour"} rule`);
            deleteBtn.addEventListener("click", () => {
                card.remove();
                clearCategoryRulesError();
                syncCategoryRulesEmptyState();
            });

            top.appendChild(fields);
            top.appendChild(deleteBtn);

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

                if (preset.hex.toLowerCase() === selectedColour) {
                    btn.classList.add("selected");
                }

                btn.addEventListener("click", () => {
                    swatchesHolder.querySelectorAll(".colour-swatch").forEach((s) => s.classList.remove("selected"));
                    btn.classList.add("selected");
                    card.dataset.selectedColour = preset.hex.toLowerCase();
                });

                swatchesHolder.appendChild(btn);
            });

            card.appendChild(top);
            card.appendChild(swatchesHolder);
            return card;
        }

        function renderCategoryRuleCards(categories = []) {
            if (!categoryRulesContainer) return;
            categoryRulesContainer.innerHTML = "";
            clearCategoryRulesError();
            categories.forEach((cat) => {
                categoryRulesContainer.appendChild(createCategoryRuleCard(cat));
            });
            syncCategoryRulesEmptyState();
        }

        function addNewCategoryRuleCard() {
            if (!categoryRulesContainer) return;
            clearCategoryRulesError();
            const usedColours = new Set(
                Array.from(categoryRulesContainer.querySelectorAll(".category-rule-card"))
                    .map((c) => (c.dataset.selectedColour || "").toLowerCase())
            );
            const unusedPreset = TASK_COLOUR_PRESETS.find((p) => !usedColours.has(p.hex.toLowerCase()));
            const defaultColour = unusedPreset ? unusedPreset.hex : "#4285f4";

            const card = createCategoryRuleCard({
                category_key: "",
                label: "",
                description: "",
                colour: defaultColour
            });
            categoryRulesContainer.appendChild(card);
            syncCategoryRulesEmptyState();

            const labelInput = card.querySelector(".category-rule-label-input");
            if (labelInput) {
                labelInput.focus();
            }
            if (typeof card.scrollIntoView === "function") {
                card.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }
        }

        async function resetCategoryRulesToDefault() {
            if (!resetCategoryRulesBtn || !categoryRulesContainer) return;
            const originalText = resetCategoryRulesBtn.textContent;
            resetCategoryRulesBtn.textContent = "Resetting...";
            resetCategoryRulesBtn.disabled = true;

            try {
                const res = await fetch("/api/email-categories/reset", { method: "POST" });
                if (res.ok) {
                    const data = await res.json();
                    renderCategoryRuleCards(Array.isArray(data.categories) ? data.categories : []);
                }
            } catch (err) {
                console.error("Error resetting email categories:", err);
                showCategoryRulesError("Failed to reset default rules.");
            } finally {
                resetCategoryRulesBtn.textContent = originalText;
                resetCategoryRulesBtn.disabled = false;
            }
        }

        async function openEmailSettingsModal() {
            if (!emailSettingsBackdrop) return;
            emailSettingsBackdrop.classList.add("open");
            document.documentElement.classList.add("email-settings-open");
            document.body.classList.add("email-settings-open");
            clearCategoryRulesError();

            try {
                const res = await fetch("/api/email-categories");
                if (!res.ok) return;
                const data = await res.json();

                if (autoSyncIntervalSelect && data.autoSyncInterval !== undefined) {
                    autoSyncIntervalSelect.value = String(data.autoSyncInterval);
                }

                if (categoryRulesContainer && Array.isArray(data.categories)) {
                    renderCategoryRuleCards(data.categories);
                }
            } catch (err) {
                console.error("Error loading email categories:", err);
            }
        }

        function closeEmailSettingsModal() {
            if (emailSettingsBackdrop) {
                emailSettingsBackdrop.classList.remove("open");
            }
            document.documentElement.classList.remove("email-settings-open");
            document.body.classList.remove("email-settings-open");
        }

        async function saveEmailSettings() {
            if (!saveSettingsBtn || !categoryRulesContainer) return;
            clearCategoryRulesError();
            const cards = Array.from(categoryRulesContainer.querySelectorAll(".category-rule-card"));
            const categories = [];

            for (const c of cards) {
                const labelInput = c.querySelector(".category-rule-label-input");
                const descInput = c.querySelector(".category-rule-desc-input");
                const label = labelInput ? labelInput.value.trim() : "";
                const description = descInput ? descInput.value.trim() : "";

                if (!label) {
                    if (labelInput) {
                        labelInput.classList.add("input-error");
                        labelInput.focus();
                    }
                    showCategoryRulesError("Please name every colour rule (or delete empty ones) before saving.");
                    return;
                }

                categories.push({
                    category_key: c.dataset.categoryKey || "",
                    label,
                    description,
                    colour: c.dataset.selectedColour || "#4285f4"
                });
            }

            const autoSyncInterval = autoSyncIntervalSelect ? Number(autoSyncIntervalSelect.value) : 15;

            const originalText = saveSettingsBtn.textContent;
            saveSettingsBtn.textContent = "Saving...";

            try {
                const res = await fetch("/api/email-categories", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ categories, autoSyncInterval, replace: true })
                });
                if (res.ok) {
                    const savedData = await res.json();
                    if (Array.isArray(savedData.categories)) {
                        renderCategoryRuleCards(savedData.categories);
                    }
                    saveSettingsBtn.textContent = "✓ Saved!";
                    setTimeout(() => {
                        saveSettingsBtn.textContent = originalText;
                        closeEmailSettingsModal();
                    }, 600);
                } else {
                    const errData = await res.json().catch(() => ({}));
                    if (errData.error) {
                        showCategoryRulesError(errData.error);
                    }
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
            emailSettingsBtn.addEventListener("click", () => {
                closeHeaderMenu();
                openEmailSettingsModal();
            });
        }
        if (addCategoryRuleBtn) {
            addCategoryRuleBtn.addEventListener("click", addNewCategoryRuleCard);
        }
        if (resetCategoryRulesBtn) {
            resetCategoryRulesBtn.addEventListener("click", resetCategoryRulesToDefault);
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
            openHeaderMenu,
            closeHeaderMenu,
            toggleHeaderMenu,
            openEmailSettingsModal,
            closeEmailSettingsModal,
            addNewCategoryRuleCard,
            saveEmailSettings
        };
    }

    return { initGoogleSync };
});
