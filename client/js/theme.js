(function (root, factory) {
    if (typeof module !== "undefined" && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduliteModules = root.ScheduliteModules || {};
        root.ScheduliteModules.theme = factory();
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    function initTheme() {
        const themeToggleBtn = document.getElementById("theme-toggle-btn");

        function applyTheme(isDark) {
            document.body.classList.toggle("dark-mode", Boolean(isDark));
            if (themeToggleBtn) {
                themeToggleBtn.textContent = isDark ? "☀️ Light" : "🌙 Dark";
                themeToggleBtn.setAttribute("aria-pressed", String(Boolean(isDark)));
            }
            try {
                localStorage.setItem("schedulite_theme", isDark ? "dark" : "light");
            } catch (_) {
                // Ignore storage errors
            }
        }

        function toggleTheme() {
            const nextDark = !document.body.classList.contains("dark-mode");
            applyTheme(nextDark);
        }

        if (themeToggleBtn) {
            themeToggleBtn.addEventListener("click", toggleTheme);
        }

        try {
            const savedTheme = localStorage.getItem("schedulite_theme");
            if (savedTheme === "dark") {
                applyTheme(true);
            } else if (savedTheme === "light") {
                applyTheme(false);
            }
        } catch (_) {
            // Ignore storage errors
        }

        return {
            applyTheme,
            toggleTheme
        };
    }

    return { initTheme };
});
