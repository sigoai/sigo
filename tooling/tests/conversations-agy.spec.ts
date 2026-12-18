import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Real-core Playwright E2E for Antigravity (`agy`) native TUI Terminal <-> Chat switching (ADR-0086, SIGO-1030):
// - Launches a stand-in `agy` executable in an isolated `herdr-core` with a temporary `SIGO_AGY_HOME`
//   (never touching `~/.gemini` and independent of any host-installed `agy` binary/version).
// - Verifies hand-typed / plain `agy` opens Terminal by default on Web, switches to Chat seamlessly,
//   renders transcript entries (user, assistant, tool calls/results, zero thinking), sends a message
//   from Chat into the terminal, and switches back to Terminal without restarting the process.

const AGY_FIXTURE = join(
  process.cwd(),
  "crates/sigo-conversations/tests/fixtures/conversations/agy/1.5.32/transcript_full.jsonl",
);
const AGY_CONVERSATION_ID = "11112222-3333-4444-8555-666677778888";
const hc = process.env.SIGO_TEST_HC;

const FAKE_AGY = String.raw`#!/usr/bin/env python3
import json, os, shutil, sys

if len(sys.argv) > 1 and sys.argv[1] == "--version":
    print("1.5.32", flush=True)
    sys.exit(0)

agy_home, fixture, conv_id = sys.argv[1], sys.argv[2], sys.argv[3]
presence_dir = os.path.join(agy_home, "presence")
logs_dir = os.path.join(agy_home, "brain", conv_id, ".system_generated", "logs")
os.makedirs(presence_dir, exist_ok=True)
os.makedirs(logs_dir, exist_ok=True)

transcript = os.path.join(logs_dir, "transcript_full.jsonl")
shutil.copy(fixture, transcript)

# Keep the presence lock open on a live file descriptor so AgyAdapter resolves this conversation.
lock_path = os.path.join(presence_dir, conv_id + ".lock")
lock_fd = open(lock_path, "wb")

def report(state):
    sys.stdout.write("\x1b]7501;state=" + state + ":app=antigravity\x1b\\")
    sys.stdout.flush()

def draw_prompt():
    sys.stdout.write(
        "\x1b[2J\x1b[H"
        "\u256d" + ("\u2500" * 34) + "\u256e\n"
        "\u2502 >                                \u2502\n"
        "\u2570" + ("\u2500" * 34) + "\u256f\n"
    )
    sys.stdout.flush()

report("idle")
draw_prompt()

step = 10
for raw in sys.stdin:
    text = raw.strip()
    if not text:
        continue
    if text == "x":
        break
    user_record = {
        "step_index": step,
        "source": "USER_EXPLICIT",
        "type": "USER_INPUT",
        "status": "DONE",
        "created_at": "2026-12-17T10:01:00Z",
        "content": "<USER_REQUEST>\n" + text + "\n</USER_REQUEST>",
    }
    step += 1
    model_record = {
        "step_index": step,
        "source": "MODEL",
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "created_at": "2026-12-17T10:01:01Z",
        "model": "gemini-3-pro-high",
        "content": "Acknowledged from fake agy: " + text,
    }
    step += 1
    with open(transcript, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(user_record) + "\n")
        handle.write(json.dumps(model_record) + "\n")
        handle.flush()
    report("idle")
    draw_prompt()

lock_fd.close()
`;

test("hand-typed agy defaults to Terminal on Web, switches to Chat, renders transcript with zero thinking, sends a message, and switches back to Terminal (SIGO-1030)", async ({
  page,
}) => {
  test.skip(!hc, "Real-core test: set SIGO_TEST_HC to an hc binary.");
  test.setTimeout(90_000);

  const root = mkdtempSync("/tmp/sigo-conversations-agy-");
  const binDir = join(root, "bin");
  const agyHome = join(root, "agy-home");
  const fakeAgyPath = join(binDir, "agy");
  const pathEnv = `${binDir}:${process.env.PATH ?? ""}`;
  const environment = {
    ...process.env,
    PATH: pathEnv,
    HOME: root,
    SIGO_AGY_HOME: agyHome,
    HC_SOCKET: join(root, "core.sock"),
    XDG_STATE_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env: environment, cwd: root, encoding: "utf8", timeout: 15_000 });
  let local: LocalEnvironment | undefined;
  let coreStarted = false;

  try {
    core("server", "start");
    coreStarted = true;
    mkdirSync(binDir, { recursive: true });
    mkdirSync(agyHome, { recursive: true });
    writeFileSync(fakeAgyPath, FAKE_AGY);
    chmodSync(fakeAgyPath, 0o755);
    copyFileSync(AGY_FIXTURE, join(root, "agy-fixture.jsonl"));

    const agyAddress = (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "agy",
          fakeAgyPath,
          agyHome,
          join(root, "agy-fixture.jsonl"),
          AGY_CONVERSATION_ID,
        ),
      ) as { address: string }
    ).address;

    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-agy",
            name: "Antigravity",
            folder: root,
            tabs: [
              {
                id: "tab-agy",
                name: "Main",
                root: {
                  type: "block",
                  id: "pane-agy",
                  content: { terminal: agyAddress },
                },
              },
            ],
          },
        ],
      },
    });

    local = await startLocalEnvironment({
      root,
      coreSocket: environment.HC_SOCKET,
      env: {
        PATH: pathEnv,
        SIGO_AGY_HOME: agyHome,
      },
    });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(local.href);

    const pane = page.locator('[data-layout-pane="pane-agy"]');
    await expect(pane).toBeVisible({ timeout: 15_000 });

    // 1. Hand-typed / plain agy opens in Terminal view by default on Web, while exposing the Chat tab.
    const terminalTab = pane.getByRole("tab", { name: "Terminal" });
    const chatTab = pane.getByRole("tab", { name: "Chat" });
    await expect(terminalTab).toBeVisible({ timeout: 15_000 });
    await expect(chatTab).toBeVisible({ timeout: 15_000 });
    await expect(terminalTab).toHaveAttribute("aria-selected", "true");
    const chatBody = pane.locator('[data-slot="pane-card-chat"]');
    await expect(chatBody).toHaveCount(0);

    let initialPid: number | undefined;
    await expect
      .poll(() => {
        initialPid = (
          JSON.parse(core("get", agyAddress, "--json")) as { foreground?: { pid?: number } }
        ).foreground?.pid;
        return initialPid;
      })
      .toBeGreaterThan(0);

    // 2. Switch seamlessly to Chat view and verify transcript entries (user, assistant, tools, zero thinking).
    await chatTab.click();
    await expect(chatBody).toBeVisible({ timeout: 15_000 });
    await expect(chatTab).toHaveAttribute("aria-selected", "true");

    await expect(
      chatBody.getByText("List files in this directory and check README.md"),
    ).toBeVisible({ timeout: 15_000 });
    await expect(chatBody.getByText(/The directory contains .*README\.md.*src\//)).toBeVisible({
      timeout: 15_000,
    });
    // Tool calls & results from the transcript render in the thread (grouped in Normal view).
    const toolGroupButton = chatBody.getByRole("button", { name: /Ran 1 command, read 1 file/i });
    await expect(toolGroupButton).toBeVisible({ timeout: 15_000 });
    await toolGroupButton.click();
    await expect(chatBody.getByText("ls -la")).toBeVisible({ timeout: 10_000 });
    await expect(chatBody.getByText(/README\.md/).first()).toBeVisible({ timeout: 10_000 });

    // Antigravity does not record thinking: zero thinking blocks in Chat.
    await expect(chatBody.getByText(/^Thought\b/i)).toHaveCount(0);
    await expect(chatBody.getByText(/^Thinking$/i)).toHaveCount(0);

    // 3. Send a message from Chat into the running agy terminal and verify the reply appears in Chat.
    const composer = chatBody.getByRole("textbox", { name: /Message/ });
    await expect(composer).toBeVisible({ timeout: 15_000 });
    await composer.fill("hello from agy chat");
    await composer.press("Enter");

    await expect(chatBody.getByText("hello from agy chat", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(chatBody.getByText("Acknowledged from fake agy: hello from agy chat")).toBeVisible(
      { timeout: 15_000 },
    );

    // 4. Switch back to Terminal view without restarting the agy process.
    await terminalTab.click();
    await expect(chatBody).toHaveCount(0, { timeout: 10_000 });
    await expect(terminalTab).toHaveAttribute("aria-selected", "true");

    const finalPid = (
      JSON.parse(core("get", agyAddress, "--json")) as { foreground?: { pid?: number } }
    ).foreground?.pid;
    expect(finalPid).toBe(initialPid);
  } finally {
    await local?.dispose();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // Core already exited.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
