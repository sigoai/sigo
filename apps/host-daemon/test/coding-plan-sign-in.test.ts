import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createBot, getBot, streamBots, type BotApiTransport } from "@sigo/bots/client";
import type { BotModelReadiness } from "@sigo/bots/contract";
import { startCodingPlanSignIn, updateModelSlots } from "@sigo/model-access/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import { codingPlanSelection } from "./fake-coding-plan.ts";

// In-app sign-in (ADR-0057, decision 0122): `Sign in` opens a terminal on the Bot's computer that runs the agent's
// own login command, found through the login shell; when that terminal exits, discovery runs again and the Bot's
// Model readiness turns Ready on its own.

let root: string;
let home: string;
let assets: string;
let hostDaemon: ChildProcess | undefined;
let stopCore: (() => void) | undefined;
const hc = process.env.SIGO_TEST_HC;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-sign-in-"));
  home = join(root, "home");
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(join(assets, "index.html"), "<!doctype html><html><body></body></html>");
});

afterEach(async () => {
  if (hostDaemon && hostDaemon.exitCode === null) {
    const exited = once(hostDaemon, "exit");
    hostDaemon.kill("SIGTERM");
    await exited;
  }
  hostDaemon = undefined;
  try {
    stopCore?.();
  } catch {
    // The core may already have stopped.
  }
  stopCore = undefined;
  rmSync(root, { recursive: true, force: true });
});

/**
 * Fake Codex found only through the login profiles: `login status` succeeds once `signedIn` exists; `login` records
 * its own argv, signs in, and stays open until `release` exists, like a login waiting on the browser.
 */
function writeFakeCodex(
  agentDirectory: string,
  files: Record<"signedIn" | "release" | "argv", string>,
) {
  mkdirSync(home, { recursive: true });
  for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
    writeFileSync(join(home, profile), `export PATH="${agentDirectory}:$PATH"\n`);
  }
  mkdirSync(agentDirectory, { recursive: true });
  const path = join(agentDirectory, "codex");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9"; exit 0; fi',
      `if [ "$1" = "login" ] && [ "$2" = "status" ]; then [ -e '${files.signedIn}' ]; exit $?; fi`,
      'if [ "$1" = "login" ]; then',
      `  printf '%s %s\\n' "$0" "$*" > '${files.argv}'`,
      `  : > '${files.signedIn}'`,
      `  while [ ! -e '${files.release}' ]; do sleep 0.1; done`,
      "  exit 0",
      "fi",
      "exit 2",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

/** Isolated real herdr-core whose terminals start from a bare PATH and the test HOME. */
function startIsolatedCore(): string {
  const coreRoot = join(root, "core");
  mkdirSync(coreRoot, { recursive: true });
  const socket = join(coreRoot, "hc.sock");
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    SHELL: "/bin/sh",
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: coreRoot,
    XDG_CONFIG_HOME: coreRoot,
    XDG_STATE_HOME: coreRoot,
    XDG_DATA_HOME: coreRoot,
    XDG_CACHE_HOME: coreRoot,
  };
  const runHc = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: coreRoot, encoding: "utf8", timeout: 15_000 });
  runHc("server", "start");
  stopCore = () => runHc("server", "stop");
  return socket;
}

async function startHostDaemonProcess(coreSocket: string): Promise<URL> {
  const child = spawn(
    process.execPath,
    [
      "--conditions=@sigo/source",
      fileURLToPath(new URL("./login-shell-host-daemon.ts", import.meta.url)),
      join(root, "state"),
      assets,
      coreSocket,
    ],
    {
      env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: tmpdir() },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  hostDaemon = child;
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    let output = "";
    child.once("exit", (code) => reject(new Error(`Host daemon exited (${code}): ${stderr}`)));
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      const match = /launch (\S+)/.exec(output);
      if (match?.[1]) resolve(new URL(match[1]));
    });
  });
}

async function ownerTransport(launch: URL): Promise<BotApiTransport> {
  const origin = launch.origin;
  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token: launch.searchParams.get("token") }),
  });
  expect(exchange.status).toBe(200);
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0] ?? "";
  const post = async (path: string, body: unknown, signal?: AbortSignal) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  return {
    async postJson(path, body, signal) {
      const response = await post(path, body, signal);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      return response.json();
    },
    openStream: post,
  };
}

test.skipIf(!hc)(
  "Sign in runs the agent's login command in a terminal and readiness turns Ready when it exits",
  async () => {
    const files = {
      signedIn: join(root, "codex-signed-in"),
      release: join(root, "codex-login-release"),
      argv: join(root, "codex-login-argv.txt"),
    };
    const codex = writeFakeCodex(join(home, "agents", "bin"), files);
    const transport = await ownerTransport(await startHostDaemonProcess(startIsolatedCore()));

    const { bot } = await createBot(transport, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 3, tone: 2 },
    });
    await updateModelSlots(transport, codingPlanSelection("codex", bot.id));
    expect((await getBot(transport, bot.id)).modelReadiness).toMatchObject({
      state: "sign_in_required",
      fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
    });

    const pushes: BotModelReadiness[] = [];
    const stream = new AbortController();
    void streamBots(transport, {
      botId: bot.id,
      signal: stream.signal,
      onEvent(event) {
        if (event.kind === "model_readiness_updated" && event.botId === bot.id) {
          pushes.push(event.modelReadiness);
        }
      },
    }).catch(() => undefined);

    try {
      const started = await startCodingPlanSignIn(transport, { codingPlan: "codex" });
      expect(started.terminal.address).not.toBe("");

      // The terminal runs the discovered Codex by its absolute path with its own login command.
      await expect.poll(() => existsSync(files.argv), { timeout: 20_000 }).toBe(true);
      expect(readFileSync(files.argv, "utf8")).toBe(`${codex} login\n`);

      // Signed in, but the login terminal is still open: readiness has not been checked again yet.
      expect((await getBot(transport, bot.id)).modelReadiness?.state).toBe("sign_in_required");

      writeFileSync(files.release, "");
      await expect.poll(() => pushes.at(-1)?.state, { timeout: 20_000 }).toBe("ready");
      expect((await getBot(transport, bot.id)).modelReadiness).toMatchObject({
        state: "ready",
        fix: null,
      });
    } finally {
      stream.abort();
    }
  },
  90_000,
);

test("Sign in without a reachable core on the computer is refused and opens nothing", async () => {
  const transport = await ownerTransport(
    await startHostDaemonProcess(join(root, "missing-core.sock")),
  );
  const response = await transport.openStream("/api/models/sign-in", { codingPlan: "codex" });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: "core_unavailable" });

  const invalid = await transport.openStream("/api/models/sign-in", { codingPlan: "opencode" });
  expect(invalid.status).toBe(400);
}, 60_000);
