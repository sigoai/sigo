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

import { createBot, getBot, sendBotMessage, type BotApiTransport } from "@sigo/bots/client";
import { botReplyText } from "@sigo/bots/contract";
import { AGENT_AVAILABILITY_PATH } from "@sigo/layout/contract";
import { getModelAccessOverview, updateModelSlots } from "@sigo/model-access/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { z } from "zod";

import { codingPlanSelection } from "./fake-coding-plan.ts";

// Host runtime discovery regression (ADR-0057): a Finder- or Dock-launched app has PATH=/usr/bin:/bin, and only the
// person's login shell profiles put their coding agents on PATH. Host daemon must find them there and run them by path.

let root: string;
let home: string;
let assets: string;
let hostDaemon: ChildProcess | undefined;
let stopCore: (() => void) | undefined;
const hc = process.env.SIGO_TEST_HC;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-runtime-"));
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

type Post = (path: string, body: unknown, signal?: AbortSignal) => Promise<Response>;

/** Login profiles for zsh, bash, and sh that put the person's agent directory on PATH. */
function writeLoginProfiles(agentDirectory: string): void {
  mkdirSync(home, { recursive: true });
  const line = `export PATH="${agentDirectory}:$PATH"\n`;
  for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
    writeFileSync(join(home, profile), line);
  }
}

/**
 * Fake Codex: signed in, and `exec --json` answers with one agent message. It records its own path and
 * whether a Host daemon-only variable reached it, which would mean it inherited Host daemon's environment.
 */
function writeFakeCodex(agentDirectory: string, report: string): void {
  mkdirSync(agentDirectory, { recursive: true });
  const path = join(agentDirectory, "codex");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9"; exit 0; fi',
      'if [ "$1" = "login" ] && [ "$2" = "status" ]; then echo "Logged in"; exit 0; fi',
      'if [ "$1" = "exec" ]; then',
      "  cat >/dev/null",
      `  printf '%s\\n' "$0" "host-daemon-only=\${SIGO_TEST_HOST_DAEMON_ONLY:-unset}" "brain=\${SIGO_BRAIN_MODE:-unset}" > "${report}"`,
      `  echo '{"type":"thread.started","thread_id":"thread-login-shell"}'`,
      `  echo '{"type":"item.completed","item":{"type":"agent_message","text":"Reply from the login shell codex"}}'`,
      `  echo '{"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":5}}'`,
      "  exit 0",
      "fi",
      "exit 2",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
}

async function startHostDaemonProcess(coreSocket?: string): Promise<URL> {
  const child = spawn(
    process.execPath,
    [
      "--conditions=@sigo/source",
      fileURLToPath(new URL("./login-shell-host-daemon.ts", import.meta.url)),
      join(root, "state"),
      assets,
      ...(coreSocket ? [coreSocket] : []),
    ],
    {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: home,
        TMPDIR: tmpdir(),
        SIGO_TEST_HOST_DAEMON_ONLY: "1",
      },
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

async function ownerTransport(launch: URL): Promise<BotApiTransport & { post: Post }> {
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
    post,
    async postJson(path, body, signal) {
      const response = await post(path, body, signal);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      return response.json();
    },
    openStream: post,
  };
}

test("Host daemon started with PATH=/usr/bin:/bin finds a coding agent through the login shell and a Bot replies through it", async () => {
  const agentDirectory = join(home, "agents", "bin");
  const report = join(root, "codex-run.txt");
  writeLoginProfiles(agentDirectory);
  writeFakeCodex(agentDirectory, report);

  const transport = await ownerTransport(await startHostDaemonProcess());

  const overview = await getModelAccessOverview(transport);
  expect(overview.detectedClis.find((agent) => agent.id === "codex")).toMatchObject({
    status: "ready",
    executablePath: join(agentDirectory, "codex"),
    version: "codex-cli 9.9.9",
  });

  const created = await createBot(transport, {
    name: "Login Shell Bot",
    preset: "blank",
    avatar: { seed: 7, tone: 1 },
    agentDriver: "codex",
  });
  await updateModelSlots(transport, codingPlanSelection("codex", created.bot.id));
  await sendBotMessage(transport, {
    botId: created.bot.id,
    text: "Hello",
    operationId: "op-login-shell-1",
  });

  await expect
    .poll(
      async () =>
        (await getBot(transport, created.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts).includes("Reply from the login shell codex"),
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
  expect(readFileSync(report, "utf8").split("\n")).toEqual([
    join(agentDirectory, "codex"),
    "host-daemon-only=unset",
    "brain=1",
    "",
  ]);
}, 60_000);

const FAKE_ACP_AGENT = fileURLToPath(
  new URL("../../../contexts/conversations/test/fixtures/fake-acp-agent.mjs", import.meta.url),
);

/** Isolated real herdr-core whose terminals, like Host daemon, start from a bare PATH and the test HOME. */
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

test.skipIf(!hc)(
  "Host daemon started with PATH=/usr/bin:/bin starts the Chat bridge for an agy found only through the login shell",
  async () => {
    const agentDirectory = join(home, "agents", "bin");
    const report = join(root, "agy-runs.txt");
    writeLoginProfiles(agentDirectory);
    mkdirSync(agentDirectory, { recursive: true });
    const agy = join(agentDirectory, "agy");
    writeFileSync(
      agy,
      [
        "#!/bin/sh",
        `printf '%s %s\\n' "$0" "$*" >> '${report}'`,
        'if [ "$1" = "login" ]; then exit 0; fi',
        `exec '${process.execPath}' '${FAKE_ACP_AGENT}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(agy, 0o755);
    const workdir = join(root, "work");
    mkdirSync(workdir);
    const coreSocket = startIsolatedCore();
    const { post } = await ownerTransport(await startHostDaemonProcess(coreSocket));

    const directory = z
      .object({ cores: z.array(z.object({ coreId: z.string() })).min(1) })
      .parse(await (await post("/api/terminals", {})).json());
    const coreId = directory.cores[0]!.coreId;

    const availability = await post(AGENT_AVAILABILITY_PATH, { coreId });
    expect(availability.status).toBe(200);
    expect(await availability.json()).toMatchObject({
      antigravity: "available",
      claude: "missing",
    });

    const { version } = z
      .object({ version: z.number() })
      .parse(await (await post("/api/layout", { coreId })).json());
    const created = await post("/api/layout/edit", {
      coreId,
      version,
      intent: {
        kind: "create-terminal",
        id: crypto.randomUUID(),
        placement: { kind: "space", folder: workdir },
        run: { kind: "agent-preset", preset: "antigravity" },
        worktree: null,
      },
    });
    expect(created.status).toBe(200);

    // The bridge started agy by its absolute path and speaks ACP with it.
    await expect
      .poll(() => (existsSync(report) ? readFileSync(report, "utf8") : ""), { timeout: 20_000 })
      .toContain(`${agy} acp`);
    expect(readFileSync(report, "utf8")).toContain(`${agy} --version`);
  },
  90_000,
);
