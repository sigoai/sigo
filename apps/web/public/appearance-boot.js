// First-paint appearance preset: sets `.dark` and `data-density` on the root element from stored preferences before the bundle executes,
// preventing a flash of light theme when the system is in dark mode. This deliberately duplicates the logic in `src/features/settings/appearance.ts`:
// the bundle is a module script that runs only after parsing, and both Web (`public/_headers`) and desktop use CSP `script-src 'self'`,
// which blocks inline scripts, so this is loaded as a same-origin classic blocking script. Keep keys, values, and defaults in sync with appearance.ts;
// once the bundle boots, appearance.ts takes over.
(function () {
  var theme = "system";
  var density = "comfortable";
  try {
    var stored = JSON.parse(localStorage.getItem("sigo:appearance") || "null");
    if (stored && typeof stored === "object") {
      if (stored.theme === "dark" || stored.theme === "light") theme = stored.theme;
      if (stored.density === "compact") density = "compact";
    }
  } catch {
    // Storage unavailable or invalid JSON: fall back to defaults (system theme, comfortable density), matching appearance.ts.
  }
  var root = document.documentElement;
  var systemLight =
    typeof window.matchMedia === "function" &&
    !window.matchMedia("(prefers-color-scheme: dark)").matches;
  var dark = theme === "dark" || (theme === "system" && !systemLight);
  root.classList.toggle("dark", dark);
  if (density === "compact") root.dataset.density = "compact";
  else delete root.dataset.density;
})();
