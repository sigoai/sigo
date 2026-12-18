import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Seam 3 (SIGO-175): the renderer runs on the real browser main thread and draws a single surface with WebGPU. Headless Chromium has no
// GPU adapter by default, so it needs --enable-unsafe-webgpu with Metal (ANGLE); headless WebKit has WebGPU out of the box.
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
  // Screen SAB input (SIGO-285) requires cross-origin isolation. WebKit ignores COEP credentialless, so use require-corp (test page assets are same-origin).
  server: {
    fs: {
      allow: ["../.."],
    },
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  test: {
    name: "terminal-renderer",
    // expect.poll polls until the condition holds. Its default 1s cap acts as a shorter second wall clock under the 15s browser test timeout and flakes under load (SIGO-307);
    // keep the cap strictly as a hang guard inside the test timeout so it fails first with the latest reading.
    expect: { poll: { timeout: 12_000 } },
    include: ["src/**/*.test.ts"],
    // Wall-clock frame duration baselines (perf.test.ts) fluctuate with machine load and GPU contention, so they are excluded from the routine quality gate: only run during `pnpm perf`
    // (SIGO_PERF=1). Rendering assertions in the quality gate inspect rendered frames and frame counts, not wall clock.
    // The per-frame work gate (frame-budget.test.ts) needs a hardware GPU (SIGO-358): GPU-less CI runners set SIGO_RENDERER_NO_GPU=1 to leave it
    // to the macOS renderer-gpu job instead of timing out on SwiftShader. Without the flag it runs everywhere, and fails fast on a software rasterizer in CI.
    exclude: [
      ...(process.env["SIGO_PERF"] !== "1" ? ["src/perf.test.ts"] : []),
      ...(process.env["SIGO_RENDERER_NO_GPU"] === "1" ? ["src/frame-budget.test.ts"] : []),
    ],
    // Performance baseline: when SIGO_PERF_UPDATE=1 (with SIGO_PERF=1), perf.test.ts updates perf/<browser>-<platform>.json instead of comparing.
    provide: {
      perfUpdate: process.env["SIGO_PERF_UPDATE"] === "1",
      // Directory for side-by-side screenshot evidence (absolute path); skips writing PNGs when unset.
      evidenceDir: process.env["SIGO_EVIDENCE_DIR"] ?? "",
      // Fail on CI if the page lacks cross-origin isolation; skip locally when missing.
      ci: process.env["CI"] !== undefined,
    },
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      screenshotFailures: false,
      instances: [
        {
          browser: "chromium",
          provider: playwright({
            launchOptions: { args: ["--enable-unsafe-webgpu", "--use-angle=metal"] },
          }),
        },
        { browser: "webkit" },
      ],
    },
  },
});
