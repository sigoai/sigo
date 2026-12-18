// System probes for Sigo harness verification capabilities (SIGO-559).
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

import { inspectRustTools, RUST_VERSION, WASM_TARGET } from "../check/rust-toolchain.mjs";
import { designStatusSchema } from "../design/src/status.ts";

const execFileAsync = promisify(execFile);

export const CAPABILITY_NAMES = [
  "gui",
  "hc",
  "devCore",
  "multica",
  "playwright",
  "canvasSync",
  "designRender",
  "rust",
  "remoteCache",
  "agentDevice",
];

// Canvas sync and design render data come from `design status --json` (tooling/design/src/status.ts), not from probes here.
const DESIGN_CLI = fileURLToPath(new URL("../design/src/cli.ts", import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL("../../package.json", import.meta.url));
const BROWSER_REMEDY = "pnpm exec playwright install chromium";
const FONTS_REMEDY = "git checkout -- tooling/design/fonts";
const AGENT_DEVICE_INSTALL_REMEDY = "pnpm install --frozen-lockfile";
const AGENT_DEVICE_STATE_REMEDY =
  "Confirm a private shared AGENT_DEVICE_STATE_DIR that you own or fix the state-directory parent permissions (do not change permissions from a verification run)";
/** The shared `design status` run has its own deadline, so one probe's abort cannot cancel it for the other. */
const DESIGN_STATUS_TIMEOUT_MS = 3000;

const RUST_TOOLCHAIN_REMEDY = `rustup toolchain install ${RUST_VERSION}`;
const RUST_TOOLS = [
  "cargo",
  "rustfmt",
  "clippy",
  WASM_TARGET,
  "cargo-nextest",
  "cargo-deny",
  "cargo-machete",
  "cargo-bloat",
];

const DEV_CORE_SESSION = "sigo-dev";
const MULTICA_WORKSPACE_SLUG = "sigo";

const INHERITED_CORE_VARIABLES = [
  "HC_SOCKET",
  "HC_SESSION",
  "HC_TERMINAL_SOCKET",
  "HC_TERMINAL_ID",
  "HC_SCOPE",
  "SIGO_CORE_SOCKETS",
  "SIGO_WEB_ORIGIN",
  "SIGO_STATE_DIR",
];

export const FALLBACK_REMEDIES = {
  gui: "Run inside a graphical session with SIGO_TEST_DESKTOP=1",
  hc: 'Install herdr-core (hc) and export SIGO_TEST_HC="$(command -v hc)"',
  devCore: "pnpm dev --dev-core",
  multica: "multica auth login",
  playwright: BROWSER_REMEDY,
  canvasSync: "pnpm design:sync",
  designRender: `${BROWSER_REMEDY} && ${FONTS_REMEDY}`,
  rust: RUST_TOOLCHAIN_REMEDY,
  remoteCache:
    "Configure read-only Turbo and sccache R2 cache env vars (see docs/agents/remote-cache.md)",
  agentDevice: AGENT_DEVICE_STATE_REMEDY,
};

const devCoreStatusSchema = z.object({
  pid: z.number().int().positive(),
  version: z.string().min(1),
});

const multicaWorkspaceListSchema = z.array(
  z.object({
    id: z.string().min(1),
    slug: z.string().min(1),
  }),
);

export function errorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function commandFailureDetail(error) {
  if (error && typeof error === "object" && typeof error.stderr === "string") {
    const stderr = error.stderr.trim();
    if (stderr) return stderr;
  }
  return errorMessage(error);
}

export function createDefaultSystem() {
  return {
    platform: process.platform,
    env: process.env,
    homedir: homedir(),
    run: (command, args, { env, signal } = {}) =>
      execFileAsync(command, args, { encoding: "utf8", env, signal }),
    fileExists: (target) => existsSync(target),
    isSocketListening: (socketPath, signal) => probeUnixSocket(socketPath, signal),
    resolvePlaywrightChromium: async () => {
      const { chromium } = await import("@playwright/test");
      return chromium.executablePath();
    },
  };
}

function probeUnixSocket(socketPath, signal) {
  if (!existsSync(socketPath)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    const settle = (listening) => {
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(listening);
    };
    const onAbort = () => settle(false);
    if (signal?.aborted) {
      settle(false);
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

function sharedCoreEnvironment(root, socket, env) {
  const scrubbed = { ...env };
  for (const name of INHERITED_CORE_VARIABLES) delete scrubbed[name];
  return {
    ...scrubbed,
    HC_SESSION: DEV_CORE_SESSION,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_STATE_HOME: root,
  };
}

function parseJson(raw) {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

function guiRemedyFor(platform) {
  if (platform === "linux") {
    return "xvfb-run -a env SIGO_TEST_DESKTOP=1 pnpm test:e2e --project=desktop";
  }
  if (platform === "darwin") {
    return "Run from a macOS graphical login session (Aqua) with SIGO_TEST_DESKTOP=1";
  }
  return FALLBACK_REMEDIES.gui;
}

async function probeGui(system, signal) {
  const desktopEnabled = system.env.SIGO_TEST_DESKTOP === "1";
  const envNote = desktopEnabled
    ? "SIGO_TEST_DESKTOP=1"
    : "SIGO_TEST_DESKTOP unset; set SIGO_TEST_DESKTOP=1 for desktop E2E";

  if (system.platform === "darwin") {
    const { stdout } = await system.run("launchctl", ["managername"], { env: system.env, signal });
    const manager = stdout.trim();
    if (manager === "Aqua") {
      return { available: true, detail: `macOS Aqua session (${envNote})`, remedy: null };
    }
    return {
      available: false,
      detail: `macOS GUI session unavailable (launchctl managername: ${manager || "empty"})`,
      remedy: guiRemedyFor("darwin"),
    };
  }

  if (system.platform === "linux") {
    if (system.env.DISPLAY) {
      return {
        available: true,
        detail: `Linux X11 (DISPLAY=${system.env.DISPLAY}; ${envNote})`,
        remedy: null,
      };
    }
    if (system.env.WAYLAND_DISPLAY) {
      return {
        available: true,
        detail: `Linux Wayland (WAYLAND_DISPLAY=${system.env.WAYLAND_DISPLAY}; ${envNote})`,
        remedy: null,
      };
    }
    return {
      available: false,
      detail: `No DISPLAY or WAYLAND_DISPLAY set (${desktopEnabled ? "SIGO_TEST_DESKTOP=1" : "SIGO_TEST_DESKTOP unset"})`,
      remedy: guiRemedyFor("linux"),
    };
  }

  if (system.platform === "win32") {
    if (!system.env.SSH_CONNECTION && !system.env.SSH_TTY) {
      return { available: true, detail: `Windows desktop session (${envNote})`, remedy: null };
    }
    return {
      available: false,
      detail: "Headless SSH session detected on Windows",
      remedy: guiRemedyFor("win32"),
    };
  }

  return {
    available: false,
    detail: `Unsupported platform for GUI detection: ${system.platform}`,
    remedy: guiRemedyFor(system.platform),
  };
}

async function probeHc(system, signal) {
  const configured = system.env.SIGO_TEST_HC?.trim() || "";
  const binary = configured || "hc";
  try {
    const { stdout } = await system.run(binary, ["--version"], { env: system.env, signal });
    const version = stdout.trim().split(/\r?\n/)[0]?.trim() || "";
    if (!version) {
      return {
        available: false,
        detail: `${binary} --version produced empty output`,
        remedy: configured
          ? "Verify SIGO_TEST_HC or unset it and install hc on PATH"
          : FALLBACK_REMEDIES.hc,
      };
    }
    return {
      available: true,
      detail: configured
        ? `${version} (SIGO_TEST_HC=${configured})`
        : `${version} (on PATH; set SIGO_TEST_HC="$(command -v hc)" for real-core tests)`,
      remedy: null,
    };
  } catch (error) {
    return {
      available: false,
      detail: configured
        ? `SIGO_TEST_HC (${configured}) failed: ${errorMessage(error)}`
        : `hc not available on PATH: ${errorMessage(error)}`,
      remedy: configured
        ? "Verify SIGO_TEST_HC or unset it and install hc on PATH"
        : FALLBACK_REMEDIES.hc,
    };
  }
}

async function probeDevCore(system, signal) {
  const configured = system.env.SIGO_DEV_HOME;
  if (configured && !path.isAbsolute(configured)) {
    return {
      available: false,
      detail: `SIGO_DEV_HOME must be an absolute path: ${configured}`,
      remedy: "Unset SIGO_DEV_HOME or set an absolute path, then run pnpm dev --dev-core",
    };
  }
  const root = configured || path.join(system.env.HOME || system.homedir, ".sigo-dev");
  const socket = path.join(root, "herdr-core", `${DEV_CORE_SESSION}.sock`);

  // Probe socket directly so an inactive shared dev core is never auto-started by `hc server status`.
  const listening = await system.isSocketListening(socket, signal);
  if (!listening) {
    return {
      available: false,
      detail: `Shared dev core is not running (${socket})`,
      remedy: FALLBACK_REMEDIES.devCore,
    };
  }

  const binary = system.env.SIGO_TEST_HC?.trim() || "hc";
  try {
    const { stdout } = await system.run(binary, ["server", "status", "--json"], {
      env: sharedCoreEnvironment(root, socket, system.env),
      signal,
    });
    const parsedJson = parseJson(stdout);
    if (!parsedJson.ok) {
      return {
        available: false,
        detail: `Shared dev core socket is listening (${socket}), but status JSON was invalid: ${parsedJson.error}`,
        remedy: "pnpm dev:core status",
      };
    }
    const status = devCoreStatusSchema.safeParse(parsedJson.value);
    if (!status.success) {
      return {
        available: false,
        detail: `Shared dev core socket is listening (${socket}), but status output missed pid or version`,
        remedy: "pnpm dev:core status",
      };
    }
    return {
      available: true,
      detail: `Running (pid ${status.data.pid}, hc ${status.data.version}, ${socket})`,
      remedy: null,
    };
  } catch (error) {
    return {
      available: false,
      detail: `Shared dev core socket is listening (${socket}), but status query failed: ${errorMessage(error)}`,
      remedy: "pnpm dev:core status",
    };
  }
}

async function probeMultica(system, signal) {
  try {
    const { stdout } = await system.run("multica", ["workspace", "list", "--output", "json"], {
      env: system.env,
      signal,
    });
    const parsedJson = parseJson(stdout);
    if (!parsedJson.ok) {
      return {
        available: false,
        detail: `Multica workspace list returned invalid JSON: ${parsedJson.error}`,
        remedy: FALLBACK_REMEDIES.multica,
      };
    }
    const workspaces = multicaWorkspaceListSchema.safeParse(parsedJson.value);
    if (!workspaces.success) {
      return {
        available: false,
        detail: "Multica workspace list returned an unexpected payload",
        remedy: FALLBACK_REMEDIES.multica,
      };
    }
    const sigoWorkspace = workspaces.data.find((item) => item.slug === MULTICA_WORKSPACE_SLUG);
    if (!sigoWorkspace) {
      return {
        available: false,
        detail: `Authenticated, but workspace "${MULTICA_WORKSPACE_SLUG}" was not found`,
        remedy: "multica auth login && multica workspace list",
      };
    }
    return {
      available: true,
      detail: `Authenticated (workspace ${MULTICA_WORKSPACE_SLUG})`,
      remedy: null,
    };
  } catch (error) {
    return {
      available: false,
      detail: `Multica check failed: ${errorMessage(error)}`,
      remedy: FALLBACK_REMEDIES.multica,
    };
  }
}

async function probePlaywright(system, signal) {
  try {
    const executablePath = await system.resolvePlaywrightChromium(signal);
    if (!executablePath) {
      return {
        available: false,
        detail: "Playwright Chromium executable path is empty",
        remedy: FALLBACK_REMEDIES.playwright,
      };
    }
    if (!system.fileExists(executablePath)) {
      return {
        available: false,
        detail: `Chromium binary not found at ${executablePath}`,
        remedy: FALLBACK_REMEDIES.playwright,
      };
    }
    return {
      available: true,
      detail: `Chromium installed (${executablePath})`,
      remedy: null,
    };
  } catch (error) {
    return {
      available: false,
      detail: `Playwright check failed: ${errorMessage(error)}`,
      remedy: FALLBACK_REMEDIES.playwright,
    };
  }
}

async function readDesignStatus(system, signal) {
  const { stdout } = await system.run(process.execPath, [DESIGN_CLI, "status", "--json"], {
    env: system.env,
    signal,
  });
  const parsedJson = parseJson(stdout);
  if (!parsedJson.ok) throw new Error(`design status returned invalid JSON: ${parsedJson.error}`);
  const status = designStatusSchema.safeParse(parsedJson.value);
  if (!status.success) throw new Error("design status returned an unexpected payload");
  return status.data;
}

async function probeCanvasSync(designStatus) {
  const { canvas } = await designStatus;
  if (!canvas.ok) {
    return {
      available: false,
      detail: `Canvas sync record unreadable: ${canvas.error}`,
      remedy: FALLBACK_REMEDIES.canvasSync,
    };
  }
  const pending = canvas.changed.length + canvas.removed.length;
  const urlNote = canvas.canvasConfigured
    ? ""
    : "; SIGO_DESIGN_CANVAS_URL unset, so publishing stays Unverified";
  return {
    available: true,
    detail: `${pending} board file(s) pending publish, base version ${canvas.version ?? "(none yet)"}${urlNote}`,
    remedy: null,
  };
}

/** The iOS simulator only matters for mobile conformance, so it is a sub-detail that never makes designRender unavailable. */
function simulatorNote(simulator) {
  const remedy = simulator.remedy ? ` (remedy: ${simulator.remedy})` : "";
  return simulator.available
    ? `; ${simulator.detail}${remedy}`
    : `; iOS simulator capture unavailable: ${simulator.detail}${remedy}`;
}

async function probeDesignRender(designStatus) {
  const { chromium, fonts, simulator } = (await designStatus).render;
  if (chromium.available && fonts.available) {
    return {
      available: true,
      detail: `Chromium (${chromium.detail}) and ${fonts.detail}${simulatorNote(simulator)}`,
      remedy: null,
    };
  }
  const missing = [chromium, fonts].filter((item) => !item.available);
  const remedies = [
    ...(chromium.available ? [] : [BROWSER_REMEDY]),
    ...(fonts.available ? [] : [FONTS_REMEDY]),
  ];
  return {
    available: false,
    detail: `${missing.map((item) => item.detail).join("; ")}${simulatorNote(simulator)}`,
    remedy: remedies.join(" && "),
  };
}

async function probeRust(system, signal) {
  // Keep rustup from downloading a missing toolchain during a status query.
  const env = { ...system.env, RUSTUP_AUTO_INSTALL: "0" };
  const run = (command, args) => system.run(command, args, { env, signal });
  const [rustc, tools] = await Promise.all([
    run("rustc", ["--version"]).then(
      ({ stdout }) => stdout.trim(),
      () => null,
    ),
    inspectRustTools(RUST_TOOLS, { run, fileExists: system.fileExists }),
  ]);
  const versionMatches = rustc?.split(" ")[1] === RUST_VERSION;
  const missing = tools.filter((tool) => !tool.available);
  if (versionMatches && missing.length === 0) {
    return { available: true, detail: `${rustc}; ${RUST_TOOLS.join(", ")}`, remedy: null };
  }

  const details = [
    rustc === null
      ? "rustc not available"
      : versionMatches
        ? rustc
        : `${rustc}, but rust-toolchain.toml requires ${RUST_VERSION}`,
  ];
  if (missing.length > 0) details.push(`missing ${missing.map(({ name }) => name).join(", ")}`);
  const remedies = new Set([
    ...(versionMatches ? [] : [RUST_TOOLCHAIN_REMEDY]),
    ...missing.map(({ remedy }) => remedy),
  ]);
  return { available: false, detail: details.join("; "), remedy: [...remedies].join(" && ") };
}

function hasEnvValue(env, key) {
  return Boolean(env[key]?.trim());
}

/**
 * Inspect local read-only remote cache env vars without ever echoing token or secret values.
 */
function probeRemoteCache(system) {
  const env = system.env ?? {};

  const turboRequired = ["TURBO_API", "TURBO_TEAM", "TURBO_TOKEN"];
  const turboMissing = turboRequired.filter((key) => !hasEnvValue(env, key));
  const turboEnabled = turboMissing.length === 0;
  const turboPartial = !turboEnabled && turboMissing.length < turboRequired.length;

  const hasSccacheWrapper = env.RUSTC_WRAPPER?.trim() === "sccache";
  const hasSccacheBucket = hasEnvValue(env, "SCCACHE_BUCKET");
  const hasSccacheEndpoint = hasEnvValue(env, "SCCACHE_ENDPOINT");
  const sccacheReadOnly = env.SCCACHE_S3_RW_MODE?.trim() === "READ_ONLY";

  const sccacheMissing = [
    ...(hasSccacheWrapper ? [] : ["RUSTC_WRAPPER=sccache"]),
    ...(hasSccacheBucket ? [] : ["SCCACHE_BUCKET"]),
    ...(hasSccacheEndpoint ? [] : ["SCCACHE_ENDPOINT"]),
  ];
  const sccacheEnabled = sccacheMissing.length === 0;
  const sccacheAny =
    hasSccacheWrapper ||
    hasSccacheBucket ||
    hasSccacheEndpoint ||
    hasEnvValue(env, "SCCACHE_S3_RW_MODE");

  const turboSummary = turboEnabled
    ? "Turbo: enabled"
    : turboPartial
      ? `Turbo: not configured (missing ${turboMissing.join(", ")})`
      : "Turbo: not configured";

  let sccacheSummary;
  if (sccacheEnabled) {
    sccacheSummary = sccacheReadOnly
      ? "sccache: enabled (READ_ONLY)"
      : "sccache: enabled (security warning: set SCCACHE_S3_RW_MODE=READ_ONLY on developer machines)";
  } else if (sccacheAny) {
    const readOnlyNote = sccacheReadOnly ? "" : "; also set SCCACHE_S3_RW_MODE=READ_ONLY";
    sccacheSummary = `sccache: not configured (missing ${sccacheMissing.join(", ")}${readOnlyNote})`;
  } else {
    sccacheSummary = "sccache: not configured";
  }

  if (!turboEnabled && !sccacheEnabled) {
    const detail =
      !turboPartial && !sccacheAny
        ? "Turbo and sccache remote caches are not configured"
        : `${turboSummary}; ${sccacheSummary}`;
    return {
      available: false,
      detail,
      remedy: FALLBACK_REMEDIES.remoteCache,
    };
  }

  return {
    available: true,
    detail: `${turboSummary}; ${sccacheSummary}`,
    remedy: null,
  };
}

async function probeAgentDevice(system, signal) {
  let pin;
  try {
    const packageJson = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
    pin =
      packageJson.devDependencies?.["agent-device"] ?? packageJson.dependencies?.["agent-device"];
  } catch (error) {
    return {
      available: false,
      detail: `Could not read package.json agent-device pin: ${errorMessage(error)}`,
      remedy: AGENT_DEVICE_INSTALL_REMEDY,
    };
  }
  if (typeof pin !== "string" || !pin.trim()) {
    return {
      available: false,
      detail: "package.json does not declare an agent-device pin",
      remedy: AGENT_DEVICE_INSTALL_REMEDY,
    };
  }
  const expectedVersion = pin.trim();

  let version;
  try {
    const { stdout } = await system.run("pnpm", ["exec", "agent-device", "--version"], {
      env: system.env,
      signal,
    });
    version = stdout.trim().split(/\r?\n/)[0]?.trim() || "";
  } catch (error) {
    return {
      available: false,
      detail: `agent-device --version failed: ${commandFailureDetail(error)}`,
      remedy: AGENT_DEVICE_INSTALL_REMEDY,
    };
  }
  if (!version) {
    return {
      available: false,
      detail: "agent-device --version produced empty output",
      remedy: AGENT_DEVICE_INSTALL_REMEDY,
    };
  }
  if (version !== expectedVersion) {
    return {
      available: false,
      detail: `agent-device ${version} does not match package.json pin ${expectedVersion}`,
      remedy: AGENT_DEVICE_INSTALL_REMEDY,
    };
  }

  try {
    await system.run("pnpm", ["exec", "agent-device", "device", "status"], {
      env: system.env,
      signal,
    });
  } catch (error) {
    return {
      available: false,
      detail: `agent-device ${version} matches package.json pin, but device status failed: ${commandFailureDetail(error)}`,
      remedy: AGENT_DEVICE_STATE_REMEDY,
    };
  }

  return {
    available: true,
    detail: `agent-device ${version} matches package.json pin; device status ok`,
    remedy: null,
  };
}

export function createBuiltInProbes(system) {
  // Both design probes read one `design status --json` run, started lazily by whichever probe runs first. It runs under
  // its own deadline rather than the first probe's signal, so aborting that probe leaves the other one its result.
  let designStatus;
  const sharedDesignStatus = () => {
    designStatus ??= readDesignStatus(system, AbortSignal.timeout(DESIGN_STATUS_TIMEOUT_MS));
    return designStatus;
  };
  return {
    canvasSync: () => probeCanvasSync(sharedDesignStatus()),
    designRender: () => probeDesignRender(sharedDesignStatus()),
    gui: (signal) => probeGui(system, signal),
    hc: (signal) => probeHc(system, signal),
    devCore: (signal) => probeDevCore(system, signal),
    multica: (signal) => probeMultica(system, signal),
    playwright: (signal) => probePlaywright(system, signal),
    rust: (signal) => probeRust(system, signal),
    remoteCache: () => probeRemoteCache(system),
    agentDevice: (signal) => probeAgentDevice(system, signal),
  };
}
