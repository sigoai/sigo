import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createBot, getBot, sendBotMessage, type BotApiTransport } from "@sigo/bots/client";
import { getModelAccessOverview, updateModelSlots } from "@sigo/model-access/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import { codingPlanSelection } from "./fake-coding-plan.ts";

// Host runtime discovery regression (ADR-0057): a Finder- or Dock-launched app has PATH=/usr/bin:/bin, and only the
// person's login shell profiles put their coding agents on PATH. Companion must find them there and run them by path.

let root: string;
let home: string;
let assets: string;
let companion: ChildProcess | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-runtime-"));
  home = join(root, "home");
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(join(assets, "index.html"), "<!doctype html><html><body></body></html>");
});

afterEach(async () => {
  if (companion && companion.exitCode === null) {
    const exited = once(companion, "exit");
    companion.kill("SIGTERM");
    await exited;
  }
  companion = undefined;
  rmSync(root, { recursive: true, force: true });
});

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
 * whether a Companion-only variable reached it, which would mean it inherited Companion's environment.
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
      `  printf '%s\\n' "$0" "companion-only=\${SIGO_TEST_COMPANION_ONLY:-unset}" "brain=\${SIGO_BRAIN_MODE:-unset}" > "${report}"`,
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

async function startCompanionProcess(): Promise<URL> {
  const child = spawn(
    process.execPath,
    [
      "--conditions=@sigo/source",
      fileURLToPath(new URL("./login-shell-companion.ts", import.meta.url)),
      join(root, "state"),
      assets,
    ],
    {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: home,
        TMPDIR: tmpdir(),
        SIGO_TEST_COMPANION_ONLY: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  companion = child;
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    let output = "";
    child.once("exit", (code) => reject(new Error(`Companion exited (${code}): ${stderr}`)));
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

test("Companion started with PATH=/usr/bin:/bin finds a coding agent through the login shell and a Bot replies through it", async () => {
  const agentDirectory = join(home, "agents", "bin");
  const report = join(root, "codex-run.txt");
  writeLoginProfiles(agentDirectory);
  writeFakeCodex(agentDirectory, report);

  const transport = await ownerTransport(await startCompanionProcess());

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
            item.text.includes("Reply from the login shell codex"),
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
  expect(readFileSync(report, "utf8").split("\n")).toEqual([
    join(agentDirectory, "codex"),
    "companion-only=unset",
    "brain=1",
    "",
  ]);
}, 60_000);
