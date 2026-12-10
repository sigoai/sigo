import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Seam A (SIGO-148): public interface runs in a real browser. jsdom lacks layout and cannot measure cell dimensions, input box position, or IME event ordering,
// so Vitest browser mode drives Chromium and WebKit via Playwright. Terminal state comes from a same-thread wasm libghostty-vt
// (@sigo/terminal-vt) local presentation model published to the screen SAB (ADR-0028), with drawing handed to a recording renderer stub; pixel-level verification lives in
// @sigo/terminal-renderer.
export default defineConfig({
  resolve: {
    conditions: ["@sigo/source", "module", "browser", "development|production"],
  },
  ssr: {
    resolve: {
      conditions: ["@sigo/source", "module", "node", "development|production"],
      externalConditions: ["@sigo/source", "node", "module-sync"],
    },
  },
  // Screen SAB requires cross-origin isolation. WebKit ignores COEP credentialless, so use require-corp (test page assets are all same-origin).
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  test: {
    name: "terminal-view",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the 15s browser test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 12_000 } },
    include: ["src/**/*.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      screenshotFailures: false,
      instances: [{ browser: "chromium" }, { browser: "webkit" }],
    },
  },
});
