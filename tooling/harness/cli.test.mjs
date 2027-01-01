import assert from "node:assert/strict";
import process from "node:process";

import { test } from "vitest";

import { RUST_VERSION } from "../check/rust-toolchain.mjs";
import { main } from "./cli.mjs";
import { createBuiltInProbes } from "./probes.mjs";

function makeProbes(overrides = {}) {
  return {
    gui: () => ({
      available: true,
      detail: "macOS Aqua session (pnpm test:e2e --project=desktop-native)",
      remedy: null,
    }),
    hc: () => ({
      available: true,
      detail: "hc 0.1.23 (on PATH)",
      remedy: null,
    }),
    devCore: () => ({
      available: false,
      detail: "Shared dev core is not running (/tmp/.sigo-dev/herdr-core/sigo-dev.sock)",
      remedy: "pnpm dev --dev-core",
    }),
    sigo: () => ({
      available: true,
      detail: "Signed in, Tasks of SIGO are current (2 ready)",
      remedy: null,
    }),
    playwright: () => ({
      available: true,
      detail: "Chromium installed (/tmp/chrome)",
      remedy: null,
    }),
    webBuild: () => ({
      available: true,
      detail: "apps/web/dist built from this checkout",
      remedy: null,
    }),
    workerBuild: () => ({
      available: true,
      detail: "apps/relay/dist, apps/server/dist built from this checkout",
      remedy: null,
    }),
    sigoBinary: () => ({
      available: true,
      detail: "target/release/sigo built from this checkout",
      remedy: null,
    }),
    canvasSync: () => ({
      available: true,
      detail: "1 board file(s) pending publish since canvas version v-1",
      remedy: null,
    }),
    designRender: () => ({
      available: true,
      detail: "Chromium and 16 bundled font file(s) ready",
      remedy: null,
    }),
    rust: () => ({
      available: true,
      detail: `rustc ${RUST_VERSION}`,
      remedy: null,
    }),
    remoteCache: () => ({
      available: true,
      detail: "Turbo: enabled; sccache: enabled (READ_ONLY)",
      remedy: null,
    }),
    agentDevice: () => ({
      available: true,
      detail: "agent-device 0.22.5 matches package.json pin; device status ok",
      remedy: null,
    }),
    ...overrides,
  };
}

test("status --json prints structured capability report and always exits 0", async () => {
  const stdout = [];
  const stderr = [];
  const exitCode = await main(["status", "--json"], {
    probes: makeProbes(),
    out: (chunk) => stdout.push(chunk),
    err: (chunk) => stderr.push(chunk),
  });

  assert.equal(exitCode, 0);
  assert.equal(stderr.join(""), "");

  const parsed = JSON.parse(stdout.join(""));
  assert.deepEqual(Object.keys(parsed.capabilities), [
    "gui",
    "hc",
    "devCore",
    "sigo",
    "playwright",
    "webBuild",
    "workerBuild",
    "sigoBinary",
    "canvasSync",
    "designRender",
    "rust",
    "remoteCache",
    "agentDevice",
  ]);
  assert.deepEqual(parsed.capabilities.gui, {
    available: true,
    detail: "macOS Aqua session (pnpm test:e2e --project=desktop-native)",
    remedy: null,
  });
  assert.deepEqual(parsed.capabilities.devCore, {
    available: false,
    detail: "Shared dev core is not running (/tmp/.sigo-dev/herdr-core/sigo-dev.sock)",
    remedy: "pnpm dev --dev-core",
  });
});

test("status prints human-readable lines for all items and remedies only for unavailable items", async () => {
  const stdout = [];
  const stderr = [];
  const exitCode = await main(["status"], {
    probes: makeProbes({
      playwright: () => ({
        available: false,
        detail: "Chromium binary not found at /tmp/chrome",
        remedy: "pnpm exec playwright install chromium",
      }),
    }),
    out: (chunk) => stdout.push(chunk),
    err: (chunk) => stderr.push(chunk),
  });

  assert.equal(exitCode, 0);
  assert.equal(stderr.join(""), "");

  const output = stdout.join("");
  assert.match(output, /\[ok\] gui: macOS Aqua session \(pnpm test:e2e --project=desktop-native\)/);
  assert.match(output, /\[ok\] hc: hc 0\.1\.23 \(on PATH\)/);
  assert.match(
    output,
    /\[unavailable\] devCore: Shared dev core is not running \(\/tmp\/\.sigo-dev\/herdr-core\/sigo-dev\.sock\)\n\s+remedy: pnpm dev --dev-core/,
  );
  assert.match(output, /\[ok\] sigo: Signed in, Tasks of SIGO are current/);
  assert.match(
    output,
    /\[unavailable\] playwright: Chromium binary not found at \/tmp\/chrome\n\s+remedy: pnpm exec playwright install chromium/,
  );
  assert.equal(output.match(/remedy:/g)?.length, 2);
});

test("invalid subcommands or flags print usage to stderr and exit 2", async () => {
  for (const argv of [[], ["unknown"], ["status", "--bogus"], ["status", "extra"]]) {
    const stdout = [];
    const stderr = [];
    const exitCode = await main(argv, {
      probes: makeProbes(),
      out: (chunk) => stdout.push(chunk),
      err: (chunk) => stderr.push(chunk),
    });
    assert.equal(exitCode, 2, argv.join(" "));
    assert.equal(stdout.join(""), "", argv.join(" "));
    assert.match(stderr.join(""), /Usage:/, argv.join(" "));
  }
});

test("probe timeout or error marks only that capability unavailable without affecting others", async () => {
  const stdout = [];
  const stderr = [];
  const exitCode = await main(["status", "--json"], {
    timeoutMs: 30,
    probes: makeProbes({
      hc: () => {
        throw new Error("spawn EACCES");
      },
      devCore: () => Promise.reject(new Error("socket broken")),
      sigo: () => new Promise(() => {}),
    }),
    out: (chunk) => stdout.push(chunk),
    err: (chunk) => stderr.push(chunk),
  });

  assert.equal(exitCode, 0);
  assert.equal(stderr.join(""), "");

  const { capabilities } = JSON.parse(stdout.join(""));
  assert.equal(capabilities.gui.available, true);
  assert.equal(capabilities.playwright.available, true);

  assert.equal(capabilities.hc.available, false);
  assert.match(capabilities.hc.detail, /spawn EACCES/);
  assert.ok(capabilities.hc.remedy);

  assert.equal(capabilities.devCore.available, false);
  assert.match(capabilities.devCore.detail, /socket broken/);
  assert.ok(capabilities.devCore.remedy);

  assert.equal(capabilities.sigo.available, false);
  assert.match(capabilities.sigo.detail, /timed out/i);
  assert.ok(capabilities.sigo.remedy);
});

test("aborted probe rejection after timeout does not leak unhandled rejections", async () => {
  const stdout = [];
  let aborted = false;
  const exitCode = await main(["status", "--json"], {
    timeoutMs: 20,
    probes: makeProbes({
      sigo: (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            setTimeout(() => reject(new Error("late abort error")), 5);
          });
        }),
    }),
    out: (chunk) => stdout.push(chunk),
    err: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(exitCode, 0);
  assert.equal(aborted, true);
  const { capabilities } = JSON.parse(stdout.join(""));
  assert.equal(capabilities.sigo.available, false);
  assert.match(capabilities.sigo.detail, /timed out/i);
  assert.equal(capabilities.gui.available, true);
});

const READY_DESIGN_STATUS = {
  canvas: {
    ok: true,
    version: "1796887294-72b0",
    changed: ["DeskTaskList.dc.html"],
    removed: [],
    canvasConfigured: false,
  },
  render: {
    chromium: { available: true, detail: "/cache/chromium" },
    fonts: { available: true, detail: "16 bundled font file(s) in tooling/design/fonts" },
    simulator: {
      available: true,
      detail: "iOS simulator iPhone 17 Pro (BBB) booted",
      remedy: null,
    },
  },
};

function isDesignStatus(command, args) {
  return (
    command === process.execPath &&
    args[0]?.endsWith("tooling/design/src/cli.ts") &&
    args[1] === "status" &&
    args[2] === "--json"
  );
}

function designStatusRun(payload) {
  return async (command, args, options) => {
    if (isDesignStatus(command, args))
      return { stdout: `${JSON.stringify(payload)}\n`, stderr: "" };
    return defaultRun(command, args, options);
  };
}

async function defaultRun(command, args) {
  if (isDesignStatus(command, args)) {
    return { stdout: JSON.stringify(READY_DESIGN_STATUS), stderr: "" };
  }
  if (command === "launchctl" && args[0] === "managername") {
    return { stdout: "Aqua\n", stderr: "" };
  }
  if (command === "hc" && args[0] === "--version") {
    return { stdout: "hc 0.1.23\n", stderr: "" };
  }
  if (command === "sigo" && args.join(" ") === "task list --workspace SIGO --ready --json") {
    return { stdout: JSON.stringify({ type: "task_list", tasks: [{}, {}] }), stderr: "" };
  }
  if (command === "pnpm" && args[0] === "exec" && args[1] === "agent-device") {
    if (args[2] === "--version") return { stdout: "0.22.5\n", stderr: "" };
    if (args[2] === "device" && args[3] === "status") {
      return { stdout: "No active devices\n", stderr: "" };
    }
  }
  throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
}

function makeSystem(overrides = {}) {
  return {
    platform: "darwin",
    env: { HOME: "/Users/tester" },
    homedir: "/Users/tester",
    run: defaultRun,
    fileExists: () => true,
    inspectArtifact: async (name) => ({
      current: true,
      detail: `${name} is current`,
      remedy: null,
    }),
    isSocketListening: async () => false,
    resolvePlaywrightChromium: async () => "/cache/chromium",
    ...overrides,
  };
}

async function runStatusJson(options) {
  const stdout = [];
  const stderr = [];
  const exitCode = await main(["status", "--json"], {
    ...options,
    out: (chunk) => stdout.push(chunk),
    err: (chunk) => stderr.push(chunk),
  });
  assert.equal(exitCode, 0);
  assert.equal(stderr.join(""), "");
  return JSON.parse(stdout.join("")).capabilities;
}

test("gui probe accepts only a macOS Aqua session", async () => {
  const macAqua = await runStatusJson({
    system: makeSystem({ platform: "darwin", env: { HOME: "/Users/tester" } }),
  });
  assert.equal(macAqua.gui.available, true);
  assert.match(macAqua.gui.detail, /Aqua/);
  assert.match(macAqua.gui.detail, /--project=desktop-native/);
  assert.equal(macAqua.gui.remedy, null);

  const macBackground = await runStatusJson({
    system: makeSystem({
      platform: "darwin",
      run: async (command, args) => {
        if (command === "launchctl") return { stdout: "Background\n", stderr: "" };
        return makeSystem().run(command, args);
      },
    }),
  });
  assert.equal(macBackground.gui.available, false);
  assert.match(macBackground.gui.detail, /Background/);
  assert.match(macBackground.gui.remedy, /Aqua.*--project=desktop-native/);

  const linuxDisplay = await runStatusJson({
    system: makeSystem({
      platform: "linux",
      env: { HOME: "/home/tester", DISPLAY: ":99" },
    }),
  });
  assert.equal(linuxDisplay.gui.available, false);
  assert.match(linuxDisplay.gui.detail, /native macOS app; this host is linux/);
  assert.match(linuxDisplay.gui.remedy, /macOS/);
});

test("hc probe prefers SIGO_TEST_HC, falls back to PATH, and reports remedy when missing", async () => {
  const fromEnv = await runStatusJson({
    system: makeSystem({
      env: { HOME: "/Users/tester", SIGO_TEST_HC: "/opt/bin/hc" },
      run: async (command, args) => {
        if (command === "/opt/bin/hc" && args[0] === "--version") {
          return { stdout: "hc 0.2.0\n", stderr: "" };
        }
        return makeSystem().run(command, args);
      },
    }),
  });
  assert.equal(fromEnv.hc.available, true);
  assert.match(fromEnv.hc.detail, /hc 0\.2\.0/);
  assert.match(fromEnv.hc.detail, /SIGO_TEST_HC=\/opt\/bin\/hc/);
  assert.equal(fromEnv.hc.remedy, null);

  const fromPath = await runStatusJson({ system: makeSystem() });
  assert.equal(fromPath.hc.available, true);
  assert.match(fromPath.hc.detail, /hc 0\.1\.23/);
  assert.match(fromPath.hc.detail, /PATH/);

  const missing = await runStatusJson({
    system: makeSystem({
      run: async (command, args) => {
        if (command === "hc") throw new Error("spawn hc ENOENT");
        return makeSystem().run(command, args);
      },
    }),
  });
  assert.equal(missing.hc.available, false);
  assert.match(missing.hc.detail, /ENOENT/);
  assert.match(missing.hc.remedy, /SIGO_TEST_HC/);
});

test("devCore probe checks Unix socket without auto-starting hc server and queries status when listening", async () => {
  const calls = [];
  const notListening = await runStatusJson({
    system: makeSystem({
      isSocketListening: async (socketPath) => {
        calls.push(["socket", socketPath]);
        return false;
      },
      run: async (command, args) => {
        calls.push(["run", command, args]);
        return makeSystem().run(command, args);
      },
    }),
  });
  assert.equal(notListening.devCore.available, false);
  assert.match(
    notListening.devCore.detail,
    /\/Users\/tester\/\.sigo-dev\/herdr-core\/sigo-dev\.sock/,
  );
  assert.equal(notListening.devCore.remedy, "pnpm dev --dev-core");
  assert.equal(
    calls.some(([kind, cmd, args]) => kind === "run" && cmd === "hc" && args[0] === "server"),
    false,
    "devCore probe must never call hc server status when socket is not listening",
  );

  let statusEnv;
  const listening = await runStatusJson({
    system: makeSystem({
      env: {
        HOME: "/Users/tester",
        SIGO_DEV_HOME: "/tmp/custom-sigo-dev",
        HC_SOCKET: "/tmp/outer-daily.sock",
        HC_SESSION: "default",
      },
      isSocketListening: async (socketPath) =>
        socketPath === "/tmp/custom-sigo-dev/herdr-core/sigo-dev.sock",
      run: async (command, args, opts) => {
        if (command === "hc" && args[0] === "server" && args[1] === "status") {
          statusEnv = opts?.env;
          return { stdout: JSON.stringify({ pid: 4242, version: "0.1.23" }), stderr: "" };
        }
        return makeSystem().run(command, args);
      },
    }),
  });
  assert.equal(listening.devCore.available, true);
  assert.match(listening.devCore.detail, /pid 4242/);
  assert.match(listening.devCore.detail, /0\.1\.23/);
  assert.equal(listening.devCore.remedy, null);
  assert.equal(statusEnv.HC_SESSION, "sigo-dev");
  assert.equal(statusEnv.HC_SOCKET, "/tmp/custom-sigo-dev/herdr-core/sigo-dev.sock");
  assert.equal(statusEnv.XDG_STATE_HOME, "/tmp/custom-sigo-dev");

  const statusFailed = await runStatusJson({
    system: makeSystem({
      isSocketListening: async () => true,
      run: async (command, args) => {
        if (command === "hc" && args[0] === "server") {
          return { stdout: "not-json", stderr: "" };
        }
        return makeSystem().run(command, args);
      },
    }),
  });
  assert.equal(statusFailed.devCore.available, false);
  assert.equal(statusFailed.devCore.remedy, "pnpm dev:core status");

  const relativeDevHome = await runStatusJson({
    system: makeSystem({
      env: { HOME: "/Users/tester", SIGO_DEV_HOME: "relative/dev-home" },
    }),
  });
  assert.equal(relativeDevHome.devCore.available, false);
  assert.match(relativeDevHome.devCore.detail, /absolute path/i);
});

test("sigo probe passes on the answer of a command that needs current Tasks", async () => {
  const { sigo } = await runStatusJson({ system: makeSystem() });
  assert.deepEqual(sigo, {
    available: true,
    detail: "Signed in, Tasks of SIGO are current (2 ready)",
    remedy: null,
  });
});

test("sigo probe names the next action of every failure", async () => {
  const probe = async (failure) => {
    const { sigo } = await runStatusJson({
      system: makeSystem({
        run: async (command, args) => {
          if (command !== "sigo") return defaultRun(command, args);
          if (failure instanceof Error) throw failure;
          return { stdout: failure, stderr: "" };
        },
      }),
    });
    assert.equal(sigo.available, false);
    return sigo;
  };
  // Answers of the CLI, as it prints them with `--json`.
  const refusal = (message, next) =>
    Object.assign(new Error("Command failed"), {
      code: 1,
      stdout: JSON.stringify({ type: "error", error: { code: "failed", message, next } }),
    });

  const signedOut = await probe(refusal("Sign in to your Sigo account.", "sigo login"));
  assert.match(signedOut.detail, /Sign in to your Sigo account/);
  assert.equal(signedOut.remedy, "sigo login");

  const noWorkspace = await probe(
    refusal("No Workspace matches that reference.", "sigo workspace list"),
  );
  assert.equal(noWorkspace.remedy, "sigo workspace list");

  const unnamed = await probe(refusal("The data may be out of date."));
  assert.match(unnamed.detail, /out of date/);
  assert.equal(unnamed.remedy, "sigo doctor");

  const outdated = await probe(refusal("unexpected argument '--ready' found", "sigo --help"));
  assert.equal(outdated.remedy, "sigo update");

  const missing = await probe(Object.assign(new Error("spawn sigo ENOENT"), { code: "ENOENT" }));
  assert.match(missing.detail, /not on PATH/);
  assert.match(missing.remedy, /Install Sigo/);

  assert.equal((await probe(new Error("crashed"))).remedy, "sigo doctor");
  assert.equal((await probe("not JSON")).remedy, "sigo update");
});

test("playwright probe checks Chromium executable existence on disk", async () => {
  const installed = await runStatusJson({
    system: makeSystem({
      resolvePlaywrightChromium: async () => "/cache/ms-playwright/chrome",
      fileExists: (target) => target === "/cache/ms-playwright/chrome",
    }),
  });
  assert.equal(installed.playwright.available, true);
  assert.match(installed.playwright.detail, /\/cache\/ms-playwright\/chrome/);
  assert.equal(installed.playwright.remedy, null);

  const missing = await runStatusJson({
    system: makeSystem({
      resolvePlaywrightChromium: async () => "/cache/ms-playwright/chrome",
      fileExists: () => false,
    }),
  });
  assert.equal(missing.playwright.available, false);
  assert.match(missing.playwright.detail, /\/cache\/ms-playwright\/chrome/);
  assert.equal(missing.playwright.remedy, "pnpm exec playwright install chromium");

  const broken = await runStatusJson({
    system: makeSystem({
      resolvePlaywrightChromium: async () => {
        throw new Error("cannot resolve @playwright/test");
      },
    }),
  });
  assert.equal(broken.playwright.available, false);
  assert.match(broken.playwright.detail, /cannot resolve @playwright\/test/);
  assert.equal(broken.playwright.remedy, "pnpm exec playwright install chromium");
});

test("canvasSync reports pending board files and base version from the design CLI", async () => {
  const pending = await runStatusJson({ system: makeSystem() });
  assert.equal(pending.canvasSync.available, true);
  assert.match(pending.canvasSync.detail, /1 board file\(s\) pending publish/);
  assert.match(pending.canvasSync.detail, /base version 1796887294-72b0/);
  assert.match(pending.canvasSync.detail, /SIGO_DESIGN_CANVAS_URL unset/);
  assert.equal(pending.canvasSync.remedy, null);

  const upToDate = await runStatusJson({
    system: makeSystem({
      run: designStatusRun({
        ...READY_DESIGN_STATUS,
        canvas: { ok: true, version: null, changed: [], removed: [], canvasConfigured: true },
      }),
    }),
  });
  assert.equal(upToDate.canvasSync.available, true);
  assert.match(upToDate.canvasSync.detail, /0 board file\(s\) pending publish/);
  assert.match(upToDate.canvasSync.detail, /base version \(none yet\)/);
  assert.doesNotMatch(upToDate.canvasSync.detail, /SIGO_DESIGN_CANVAS_URL/);

  const invalidRecord = await runStatusJson({
    system: makeSystem({
      run: designStatusRun({
        ...READY_DESIGN_STATUS,
        canvas: { ok: false, error: "docs/design/canvas-sync.json: version is required" },
      }),
    }),
  });
  assert.equal(invalidRecord.canvasSync.available, false);
  assert.match(invalidRecord.canvasSync.detail, /version is required/);
  assert.equal(invalidRecord.canvasSync.remedy, "pnpm design:sync");

  const cliFailed = await runStatusJson({
    system: makeSystem({
      run: async (command, args) => {
        if (isDesignStatus(command, args)) throw new Error("design CLI exited with code 1");
        return defaultRun(command, args);
      },
    }),
  });
  assert.equal(cliFailed.canvasSync.available, false);
  assert.match(cliFailed.canvasSync.detail, /design CLI exited with code 1/);
  assert.equal(cliFailed.designRender.available, false);
  assert.match(cliFailed.designRender.detail, /design CLI exited with code 1/);
});

test("designRender reports browser and bundled fonts with remedies for what is missing", async () => {
  const ready = await runStatusJson({ system: makeSystem() });
  assert.equal(ready.designRender.available, true);
  assert.match(ready.designRender.detail, /\/cache\/chromium/);
  assert.match(ready.designRender.detail, /16 bundled font file\(s\)/);
  assert.equal(ready.designRender.remedy, null);

  const noBrowser = await runStatusJson({
    system: makeSystem({
      run: designStatusRun({
        ...READY_DESIGN_STATUS,
        render: {
          ...READY_DESIGN_STATUS.render,
          chromium: { available: false, detail: "Chromium binary not found at /cache/chromium" },
        },
      }),
    }),
  });
  assert.equal(noBrowser.designRender.available, false);
  assert.match(noBrowser.designRender.detail, /Chromium binary not found/);
  assert.equal(noBrowser.designRender.remedy, "pnpm exec playwright install chromium");

  const noFonts = await runStatusJson({
    system: makeSystem({
      run: designStatusRun({
        ...READY_DESIGN_STATUS,
        render: {
          ...READY_DESIGN_STATUS.render,
          fonts: { available: false, detail: "Missing bundled font inter-latin-wght-normal.woff2" },
        },
      }),
    }),
  });
  assert.equal(noFonts.designRender.available, false);
  assert.match(noFonts.designRender.detail, /inter-latin-wght-normal\.woff2/);
  assert.equal(noFonts.designRender.remedy, "git checkout -- tooling/design/fonts");

  const neither = await runStatusJson({
    system: makeSystem({
      run: designStatusRun({
        ...READY_DESIGN_STATUS,
        render: {
          chromium: { available: false, detail: "Chromium binary not found at /cache/chromium" },
          fonts: { available: false, detail: "Missing bundled font inter-latin-wght-normal.woff2" },
        },
      }),
    }),
  });
  assert.equal(
    neither.designRender.remedy,
    "pnpm exec playwright install chromium && git checkout -- tooling/design/fonts",
  );

  const garbage = await runStatusJson({
    system: makeSystem({ run: designStatusRun({ unexpected: true }) }),
  });
  assert.equal(garbage.designRender.available, false);
  assert.match(garbage.designRender.detail, /unexpected/i);
  assert.equal(garbage.canvasSync.available, false);
});

test("designRender reports iOS simulator readiness as a detail without making Web render unavailable", async () => {
  const ready = await runStatusJson({ system: makeSystem() });
  assert.match(ready.designRender.detail, /iOS simulator iPhone 17 Pro \(BBB\) booted/);

  const noSimulator = await runStatusJson({
    system: makeSystem({
      run: designStatusRun({
        ...READY_DESIGN_STATUS,
        render: {
          ...READY_DESIGN_STATUS.render,
          simulator: {
            available: false,
            detail: "xcrun simctl unavailable: not found",
            remedy: "Install Xcode with an iOS simulator runtime",
          },
        },
      }),
    }),
  });
  assert.equal(noSimulator.designRender.available, true);
  assert.equal(noSimulator.designRender.remedy, null);
  assert.match(
    noSimulator.designRender.detail,
    /iOS simulator capture unavailable: xcrun simctl unavailable: not found \(remedy: Install Xcode with an iOS simulator runtime\)/,
  );
});

test("one probe's abort does not cancel the design status the other probe shares", async () => {
  let calls = 0;
  const probes = createBuiltInProbes(
    makeSystem({
      run: async (command, args, options = {}) => {
        if (isDesignStatus(command, args)) {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (options.signal?.aborted) throw new Error("design status aborted");
        }
        return defaultRun(command, args);
      },
    }),
  );
  const first = new AbortController();
  const canvas = probes.canvasSync(first.signal);
  first.abort();
  const render = await probes.designRender(new AbortController().signal);
  await canvas;
  assert.equal(calls, 1);
  assert.equal(render.available, true, render.detail);
});

test("canvasSync and designRender share one design CLI call", async () => {
  let calls = 0;
  await runStatusJson({
    system: makeSystem({
      run: async (command, args) => {
        if (isDesignStatus(command, args)) calls += 1;
        return defaultRun(command, args);
      },
    }),
  });
  assert.equal(calls, 1);
});

/** A complete Rust toolchain, minus the `cargo` subcommands in `missing`. */
function rustSystem({ missing = [], rustc = `rustc ${RUST_VERSION} (abc 2026-11-01)` } = {}) {
  return makeSystem({
    run: async (command, args, options) => {
      if (command === "rustc") {
        if (rustc === null) throw new Error("spawn rustc ENOENT");
        return { stdout: `${rustc}\n`, stderr: "" };
      }
      if (command === "cargo") {
        if (missing.includes(args[0])) throw new Error(`no such command: ${args[0]}`);
        return { stdout: "1.0.0\n", stderr: "" };
      }
      return defaultRun(command, args, options);
    },
  });
}

test("rust probe reports every tool when the toolchain is complete", async () => {
  const { rust } = await runStatusJson({ system: rustSystem() });
  assert.equal(rust.available, true, rust.detail);
  assert.equal(rust.remedy, null);
  for (const name of [
    `rustc ${RUST_VERSION}`,
    "rustfmt",
    "clippy",
    "cargo-nextest",
    "cargo-deny",
    "cargo-machete",
    "cargo-bloat",
  ]) {
    assert.ok(rust.detail.includes(name), `${name} in ${rust.detail}`);
  }
});

test("rust probe names each missing tool with its own remedy", async () => {
  const { rust } = await runStatusJson({
    system: rustSystem({
      missing: ["fmt", "clippy", "nextest", "deny", "machete", "bloat"],
    }),
  });
  assert.equal(rust.available, false);
  assert.match(rust.detail, /missing rustfmt, clippy, cargo-nextest/);
  assert.equal(
    rust.remedy,
    [
      `rustup component add rustfmt --toolchain ${RUST_VERSION}`,
      `rustup component add clippy --toolchain ${RUST_VERSION}`,
      "cargo binstall cargo-nextest",
      "cargo binstall cargo-deny",
      "cargo binstall cargo-machete",
      "cargo binstall cargo-bloat",
    ].join(" && "),
  );
});

test("rust probe rejects a rustc that differs from rust-toolchain.toml", async () => {
  // A version that shares the pinned one as a prefix must still be rejected.
  const near = `${RUST_VERSION}0`;
  const other = await runStatusJson({ system: rustSystem({ rustc: `rustc ${near} (abc)` }) });
  assert.equal(other.rust.available, false);
  assert.ok(
    other.rust.detail.includes(`rustc ${near}`) &&
      other.rust.detail.endsWith(`rust-toolchain.toml requires ${RUST_VERSION}`),
    other.rust.detail,
  );
  assert.equal(other.rust.remedy, `rustup toolchain install ${RUST_VERSION}`);

  const absent = await runStatusJson({
    system: rustSystem({ rustc: null, missing: ["--version"] }),
  });
  assert.equal(absent.rust.available, false);
  assert.match(absent.rust.detail, /rustc not available/);
  assert.equal(
    absent.rust.remedy
      .split(" && ")
      .filter((remedy) => remedy === `rustup toolchain install ${RUST_VERSION}`).length,
    1,
  );
});

test("agentDevice probe checks the repo-local pinned version and device status only", async () => {
  const calls = [];
  const probes = createBuiltInProbes(
    makeSystem({
      run: async (command, args) => {
        calls.push([command, ...args]);
        return defaultRun(command, args);
      },
    }),
  );
  const ready = await probes.agentDevice(new AbortController().signal);
  assert.equal(ready.available, true);
  assert.match(ready.detail, /agent-device 0\.22\.5/);
  assert.match(ready.detail, /package\.json pin/);
  assert.equal(ready.remedy, null);
  assert.deepEqual(calls, [
    ["pnpm", "exec", "agent-device", "--version"],
    ["pnpm", "exec", "agent-device", "device", "status"],
  ]);
});

test("agentDevice probe rejects version mismatch and empty version output", async () => {
  const calls = [];
  const mismatchProbes = createBuiltInProbes(
    makeSystem({
      run: async (command, args) => {
        calls.push([command, ...args]);
        if (command === "pnpm" && args[2] === "--version") {
          return { stdout: "0.21.37\n", stderr: "" };
        }
        return defaultRun(command, args);
      },
    }),
  );
  const mismatch = await mismatchProbes.agentDevice(new AbortController().signal);
  assert.equal(mismatch.available, false);
  assert.match(mismatch.detail, /0\.21\.37/);
  assert.match(mismatch.detail, /package\.json pin 0\.22\.5/);
  assert.match(mismatch.remedy, /pnpm install --frozen-lockfile/);
  assert.equal(
    calls.some((call) => call.includes("device")),
    false,
    "mismatched version must not run device status",
  );

  const emptyProbes = createBuiltInProbes(
    makeSystem({
      run: async (command, args) => {
        if (command === "pnpm" && args[2] === "--version") {
          return { stdout: "\n", stderr: "" };
        }
        return defaultRun(command, args);
      },
    }),
  );
  const empty = await emptyProbes.agentDevice(new AbortController().signal);
  assert.equal(empty.available, false);
  assert.match(empty.detail, /empty output/);
});

test("agentDevice probe reports exact device status stderr and a state-directory remedy", async () => {
  const stderr =
    "Error (COMMAND_FAILED): Refusing to use the daemon state directory /home/tester/.agent-device: /home/tester is writable by group or others, so another account can steer the path.";
  const probes = createBuiltInProbes(
    makeSystem({
      run: async (command, args) => {
        if (command === "pnpm" && args[2] === "device") {
          const error = new Error("command failed");
          error.stderr = `${stderr}\n`;
          throw error;
        }
        return defaultRun(command, args);
      },
    }),
  );
  const result = await probes.agentDevice(new AbortController().signal);
  assert.equal(result.available, false);
  assert.match(result.detail, /agent-device 0\.22\.5 matches package\.json pin/);
  assert.ok(result.detail.includes(stderr));
  assert.match(result.remedy, /AGENT_DEVICE_STATE_DIR/);
  assert.match(result.remedy, /state-directory parent permissions/);
});

test("agentDevice probe reports command unavailable with the underlying error", async () => {
  const probes = createBuiltInProbes(
    makeSystem({
      run: async (command, args) => {
        if (command === "pnpm" && args[2] === "--version") {
          const error = new Error("spawn pnpm ENOENT");
          error.stderr = "pnpm: command not found";
          throw error;
        }
        return defaultRun(command, args);
      },
    }),
  );
  const result = await probes.agentDevice(new AbortController().signal);
  assert.equal(result.available, false);
  assert.match(result.detail, /agent-device --version failed: pnpm: command not found/);
  assert.match(result.remedy, /pnpm install --frozen-lockfile/);
});

test("remoteCache probe reports full, partial, read-only warning, and unconfigured states without leaking secrets", async () => {
  const secretToken = "ro-turbo-secret-value-999";
  const secretEndpoint = "https://acct-secret.r2.cloudflarestorage.com";

  const bothConfigured = await runStatusJson({
    system: makeSystem({
      env: {
        HOME: "/Users/tester",
        TURBO_API: "https://turbo-cache.sigo.sh",
        TURBO_TEAM: "sigo",
        TURBO_TOKEN: secretToken,
        RUSTC_WRAPPER: "sccache",
        SCCACHE_BUCKET: "sigo-rust-sccache",
        SCCACHE_ENDPOINT: secretEndpoint,
        SCCACHE_S3_RW_MODE: "READ_ONLY",
      },
    }),
  });
  assert.equal(bothConfigured.remoteCache.available, true);
  assert.match(bothConfigured.remoteCache.detail, /Turbo: enabled/);
  assert.match(bothConfigured.remoteCache.detail, /sccache: enabled \(READ_ONLY\)/);
  assert.equal(bothConfigured.remoteCache.remedy, null);
  assert.doesNotMatch(bothConfigured.remoteCache.detail, new RegExp(secretToken));
  assert.doesNotMatch(bothConfigured.remoteCache.detail, /acct-secret/);

  const turboOnly = await runStatusJson({
    system: makeSystem({
      env: {
        HOME: "/Users/tester",
        TURBO_API: "https://turbo-cache.sigo.sh",
        TURBO_TEAM: "sigo",
        TURBO_TOKEN: secretToken,
      },
    }),
  });
  assert.equal(turboOnly.remoteCache.available, true);
  assert.match(turboOnly.remoteCache.detail, /Turbo: enabled/);
  assert.match(turboOnly.remoteCache.detail, /sccache: not configured/);
  assert.equal(turboOnly.remoteCache.remedy, null);
  assert.doesNotMatch(turboOnly.remoteCache.detail, new RegExp(secretToken));

  const sccacheOnlyReadOnly = await runStatusJson({
    system: makeSystem({
      env: {
        HOME: "/Users/tester",
        RUSTC_WRAPPER: "sccache",
        SCCACHE_BUCKET: "sigo-rust-sccache",
        SCCACHE_ENDPOINT: secretEndpoint,
        SCCACHE_S3_RW_MODE: "READ_ONLY",
      },
    }),
  });
  assert.equal(sccacheOnlyReadOnly.remoteCache.available, true);
  assert.match(sccacheOnlyReadOnly.remoteCache.detail, /Turbo: not configured/);
  assert.match(sccacheOnlyReadOnly.remoteCache.detail, /sccache: enabled \(READ_ONLY\)/);
  assert.equal(sccacheOnlyReadOnly.remoteCache.remedy, null);

  const sccacheWithoutReadOnly = await runStatusJson({
    system: makeSystem({
      env: {
        HOME: "/Users/tester",
        RUSTC_WRAPPER: "sccache",
        SCCACHE_BUCKET: "sigo-rust-sccache",
        SCCACHE_ENDPOINT: secretEndpoint,
      },
    }),
  });
  assert.equal(sccacheWithoutReadOnly.remoteCache.available, true);
  assert.match(sccacheWithoutReadOnly.remoteCache.detail, /sccache: enabled/);
  assert.match(sccacheWithoutReadOnly.remoteCache.detail, /SCCACHE_S3_RW_MODE=READ_ONLY/);
  assert.equal(sccacheWithoutReadOnly.remoteCache.remedy, null);

  const partialOnly = await runStatusJson({
    system: makeSystem({
      env: {
        HOME: "/Users/tester",
        TURBO_API: "https://turbo-cache.sigo.sh",
        RUSTC_WRAPPER: "sccache",
      },
    }),
  });
  assert.equal(partialOnly.remoteCache.available, false);
  assert.match(partialOnly.remoteCache.detail, /missing TURBO_TEAM, TURBO_TOKEN/);
  assert.match(partialOnly.remoteCache.detail, /missing SCCACHE_BUCKET, SCCACHE_ENDPOINT/);
  assert.match(partialOnly.remoteCache.detail, /SCCACHE_S3_RW_MODE=READ_ONLY/);
  assert.match(partialOnly.remoteCache.remedy, /docs\/agents\/remote-cache\.md/);

  const unconfigured = await runStatusJson({
    system: makeSystem({
      env: { HOME: "/Users/tester" },
    }),
  });
  assert.equal(unconfigured.remoteCache.available, false);
  assert.match(unconfigured.remoteCache.detail, /not configured/i);
  assert.match(unconfigured.remoteCache.remedy, /docs\/agents\/remote-cache\.md/);
});

test("artifact probes report an old build with the command that rebuilds it", async () => {
  const { webBuild, workerBuild, sigoBinary } = await runStatusJson({
    system: makeSystem({
      inspectArtifact: async (name) =>
        name === "sigo"
          ? { current: false, detail: "target/release/sigo is old", remedy: "pnpm build:cli" }
          : { current: true, detail: `${name} is current`, remedy: null },
    }),
  });
  assert.deepEqual(webBuild, { available: true, detail: "web is current", remedy: null });
  assert.deepEqual(workerBuild, { available: true, detail: "workers is current", remedy: null });
  assert.deepEqual(sigoBinary, {
    available: false,
    detail: "target/release/sigo is old",
    remedy: "pnpm build:cli",
  });
});
