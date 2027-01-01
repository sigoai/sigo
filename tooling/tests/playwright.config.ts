import { fileURLToPath } from "node:url";

import { defineConfig, type ReporterDescription } from "@playwright/test";
import { z } from "zod";

// The suite writes as a person, also when a coding agent runs it. These are the variables by which the
// CLI names an agent (crates/sigo-cli/src/acting_agent.rs).
for (const name of [
  "AI_AGENT",
  "AGENT",
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "CODEX_CI",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "ANTIGRAVITY_AGENT",
  "OPENCODE",
  "PI_CODING_AGENT",
  "COPILOT_CLI",
  "COPILOT_AGENT_SESSION_ID",
])
  delete process.env[name];

const workerLimit = process.env.SIGO_TEST_WORKERS;
const workers =
  workerLimit === undefined ? undefined : z.coerce.number().int().positive().parse(workerLimit);
const retryLimit = process.env.SIGO_TEST_RETRIES;
const retries =
  retryLimit === undefined ? undefined : z.coerce.number().int().nonnegative().parse(retryLimit);

// Absolute, because tooling tests import this config from another directory.
const globalSetup = fileURLToPath(new URL("./global-setup.ts", import.meta.url));
const isCI = Boolean(process.env.CI);
const checkReport = process.env.SIGO_CHECK_PLAYWRIGHT_REPORT;
const failureEvidenceReporter = fileURLToPath(
  new URL("./failure-evidence-reporter.ts", import.meta.url),
);
const reporter: ReporterDescription[] | undefined = isCI
  ? checkReport
    ? [["list"], ["json"]]
    : undefined
  : checkReport
    ? [["list"], [failureEvidenceReporter], ["json"]]
    : [["list"], [failureEvidenceReporter]];

// Keep a Playwright trace for every failed test both locally and in CI so intermittent failures can be
// classified from test-results (SIGO-382, SIGO-558). SIGO_TEST_TRACE still overrides the default mode.
const trace = z
  .enum(["off", "on", "retain-on-failure", "on-first-retry"])
  .parse(process.env.SIGO_TEST_TRACE ?? "retain-on-failure");

const browserName = (process.env.SIGO_TEST_BROWSER_NAME ?? "chromium") as
  | "chromium"
  | "webkit"
  | "firefox";

// Terminals are drawn by the Rust renderer inside a Worker (ADR-0018). Headless Chromium lacks a GPU adapter by default and falls back to software WebGL2,
// taking >100 ms per frame and causing intermittent timeouts in parallel real-core tests (SIGO-192); matching the renderer gate, enable WebGPU (Metal on macOS).
// Applies only to Chromium (headless WebKit already supports WebGPU and rejects these flags).
const chromiumGpuArgs = [
  "--enable-unsafe-webgpu",
  ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
];

const softwareWebGl =
  process.env.SIGO_TEST_SOFTWARE_WEBGL === "1" &&
  process.platform === "linux" &&
  browserName === "chromium" &&
  !process.env.SIGO_TEST_HC;

// Native NSH Desktop tests are tagged @desktop-native and run serially in their own project: a machine has only one
// clipboard, and with SIGO_TEST_SHOW_WINDOWS=1 only one keyboard focus, which parallel windows would steal.
// Web tests run in parallel as usual.
export default defineConfig({
  // Optional worker limit for local reruns to reduce timing contention with other browsers.
  ...(workers && { workers }),
  ...(retries !== undefined && { retries }),
  ...(reporter && { reporter }),
  testDir: ".",
  testMatch: "*.spec.ts",
  testIgnore: "gallery.spec.ts",
  globalSetup,
  // Run all tests with reduced motion: suppress CSS and motion animations so assertions do not wait on animations (ADR-0010).
  use: {
    reducedMotion: "reduce",
    ...(!isCI && { screenshot: "only-on-failure" }),
    trace,
    ...(process.env.SIGO_TEST_BROWSER && { channel: process.env.SIGO_TEST_BROWSER }),
    // Switch browser engine (e.g. webkit) to rerun the same suite; defaults to chromium.
    browserName,
    ...(browserName === "chromium" && { launchOptions: { args: chromiumGpuArgs } }),
  },
  projects: [
    {
      name: "web",
      grepInvert: /@desktop-native|@desktop-upgrade|@long/,
      // The software WebGPU adapter can lose its device on first presentation (SIGO-389).
      // Opt this lane into Chromium's SwiftShader WebGL fallback without enabling unsafe WebGPU.
      ...(softwareWebGl && {
        use: {
          launchOptions: {
            args: [
              "--use-gl=angle",
              "--use-angle=swiftshader-webgl",
              "--enable-unsafe-swiftshader",
            ],
          },
        },
      }),
    },
    // Waits for real minutes, so it runs only when it is asked for.
    ...(process.env.SIGO_TEST_LONG === "1" ? [{ name: "long", grep: /@long/, workers: 1 }] : []),
    // Replaces a Host daemon in launchd (ADR-0101), so it runs only when it is asked for.
    ...(process.env.SIGO_GATE_DRIVER
      ? [{ name: "desktop-upgrade", grep: /@desktop-upgrade/, workers: 1 }]
      : []),
    { name: "desktop-native", grep: /@desktop-native/, workers: 1 },
  ],
});
