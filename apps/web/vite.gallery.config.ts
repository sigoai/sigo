import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Component Gallery (SIGO-136): standalone dev-only entry, written to node_modules cache and
// excluded from production dist. Production build (vite.config.ts) prerenders the SPA shell via
// TanStack Start without referencing gallery.html, so Gallery and fixtures are not bundled;
// tooling/tests/web-bundle.test.mjs verifies this. Gallery only renders the component library and
// needs no router or Start plugins, so it does not inherit production config and only shares
// Tailwind and React Compiler. Playwright runs build + preview with this config to serve the static site.
export default defineConfig({
  plugins: [tailwindcss(), react({ compiler: true })],
  resolve: {
    dedupe: ["react", "react-dom", "@tanstack/react-query"],
  },
  build: {
    outDir: "node_modules/.cache/sigo-gallery",
    emptyOutDir: true,
    // Gallery bundles the entire component library into one entry; bundle size warnings are irrelevant for the dev site.
    chunkSizeWarningLimit: 8192,
    rolldownOptions: { input: "gallery.html" },
  },
});
