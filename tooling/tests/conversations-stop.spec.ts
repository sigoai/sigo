import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Chat Stop S1 (SIGO-511): an isolated real core runs agents that report `working` and log every key they get. Stop
// in Chat goes through core's `interrupt`, which presses the program's own stop key (Esc for Claude Code and Codex);
// the agent writes the stopped turn into its transcript like the real one, and Chat shows it as a Stopped notice.

/**
 * Stand-in agent in raw mode: arguments are the test root, `claude-code` or `codex`, its conversation id, then
 * `stubborn` to keep working through Esc, or for Codex the launch token its Chat hook reports under. It starts a turn at once (the user's message and part of a reply), starts
 * another on `w`, and on Esc writes the stop the way its agent does: Claude Code a `[Request interrupted by user]`
 * message after the partial reply, Codex only `turn_aborted`. Every read goes to `<root>/<session>.keys`.
 */
const STOP_AGENT = String.raw`
import json, os, sys, tty
root, app, session = sys.argv[1], sys.argv[2], sys.argv[3]
extra = sys.argv[4] if len(sys.argv) > 4 else ''
stubborn = extra == 'stubborn'
keys = open(root + '/' + session + '.keys', 'ab', buffering=0)
fd = sys.stdin.fileno()
tty.setraw(fd)
def report(state):
    os.write(1, ('\x1b]7501;state=' + state + ':app=' + app + '\x1b\\').encode())
if app == 'claude-code':
    os.makedirs(root + '/.claude/sessions', exist_ok=True)
    os.makedirs(root + '/.claude/projects/-work-app', exist_ok=True)
    path = root + '/.claude/projects/-work-app/' + session + '.jsonl'
    with open(root + '/.claude/sessions/' + str(os.getpid()) + '.json', 'w') as f:
        json.dump({'pid': os.getpid(), 'sessionId': session, 'cwd': '/work/app'}, f)
else:
    path = root + '/' + session + '.rollout.jsonl'
    os.makedirs(root + '/state/codex-chat', exist_ok=True)
    with open(root + '/state/codex-chat/' + extra + '.json', 'w') as f:
        json.dump({'session_id': session, 'transcript_path': path}, f)
    with open(path, 'w') as f:
        f.write(json.dumps({'type': 'session_meta', 'payload': {'id': session, 'cwd': '/work/app', 'cli_version': '0.175.0'}}) + '\n')
def append(record):
    with open(path, 'a') as f:
        f.write(json.dumps(record) + '\n')
turn = 0
def start(message, reply):
    global turn
    turn += 1
    if app == 'claude-code':
        append({'type': 'user', 'uuid': 'u%d' % turn, 'isSidechain': False, 'message': {'role': 'user', 'content': message}})
        append({'type': 'assistant', 'uuid': 'a%d' % turn, 'isSidechain': False,
                'message': {'id': 'msg_%d' % turn, 'role': 'assistant', 'content': [{'type': 'text', 'text': reply}]}})
    else:
        for item in ({'type': 'UserMessage', 'id': 'u%d' % turn, 'content': [{'type': 'text', 'text': message}]},
                     {'type': 'AgentMessage', 'id': 'a%d' % turn, 'content': [{'type': 'Text', 'text': reply}]}):
            append({'type': 'event_msg', 'payload': {'type': 'item_completed', 'item': item}})
    report('working')
def stop():
    if app == 'claude-code':
        append({'type': 'user', 'uuid': 'stop%d' % turn, 'isSidechain': False,
                'message': {'role': 'user', 'content': [{'type': 'text', 'text': '[Request interrupted by user]'}]}})
    else:
        append({'type': 'event_msg', 'payload': {'type': 'turn_aborted', 'turn_id': 'turn%d' % turn, 'reason': 'interrupted'}})
    report('idle')
start('Refactor the parser', 'Starting with the tokenizer')
while True:
    data = os.read(fd, 64)
    if not data:
        break
    keys.write(repr(data).encode() + b'\n')
    if data == b'w':
        start('Try the lexer instead', 'Looking at the lexer')
    elif b'\x1b' in data and not stubborn:
        stop()
`;

test("Stop in Chat ends the agent's turn through core, keeps the PTY size, and shows Stopped (SIGO-511)", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-chat-stop-");
  const environment = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: join(root, "hc.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env: environment, cwd: root, encoding: "utf8", timeout: 15_000 });
  let local: LocalEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "stop-agent.py"), STOP_AGENT);
    // Host daemon's state folder must stay private; the fake Codex's hook report goes inside it.
    mkdirSync(join(root, "state", "codex-chat"), { recursive: true, mode: 0o700 });
    const token = randomUUID();
    const sessions = {
      claude: "00000000-0000-4000-8000-000000000011",
      codex: "019b0000-0000-7000-8000-000000000012",
      stubborn: "00000000-0000-4000-8000-000000000013",
    };
    const agent = (
      name: keyof typeof sessions,
      app: string,
      extra: readonly string[] = [],
      last: readonly string[] = [],
    ) =>
      (
        JSON.parse(
          core(
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            name,
            ...extra,
            "python3",
            "-u",
            join(root, "bin", "stop-agent.py"),
            root,
            app,
            sessions[name],
            ...last,
          ),
        ) as { address: string }
      ).address;
    const claude = agent("claude", "claude-code");
    // Started from the Create menu, Codex carries the launch token its Chat hook reports under.
    const codex = agent("codex", "codex", ["--label", `sigo.codex-chat=${token}`], [token]);
    const stubborn = agent("stubborn", "claude-code", [], ["stubborn"]);
    const keys = (name: keyof typeof sessions) => {
      try {
        return readFileSync(join(root, `${sessions[name]}.keys`), "utf8");
      } catch {
        return "";
      }
    };
    const ptySize = (address: string) => {
      const { cols, rows } = JSON.parse(core("get", address, "--json")) as {
        cols: number;
        rows: number;
      };
      return `${cols}x${rows}`;
    };

    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-stop",
            name: "Stop",
            folder: root,
            tabs: [
              {
                id: "tab-stop",
                name: "Main",
                root: {
                  type: "row",
                  id: "tab-stop",
                  children: [
                    { id: "pane-claude", type: "block", content: { terminal: claude } },
                    { id: "pane-codex", type: "block", content: { terminal: codex } },
                    { id: "pane-stubborn", type: "block", content: { terminal: stubborn } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    await local.signIn(page);
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(local.href);

    // Claude Code: Stop shows while it works, Esc reaches it, the partial reply stays and the turn ends as Stopped.
    const claudeChat = await openChat(page, "pane-claude");
    await expect(claudeChat.getByText("Starting with the tokenizer")).toBeVisible({
      timeout: 15_000,
    });
    // Opening the pane may size the terminal (size follows attention); let that settle, then Stop must not change it.
    await page.waitForTimeout(1500);
    const sizeBeforeStop = ptySize(claude);
    await claudeChat.getByRole("button", { name: "Stop" }).click();
    await expect(claudeChat.getByRole("note").filter({ hasText: "Stopped" })).toBeVisible({
      timeout: 15_000,
    });
    expect(keys("claude")).toBe("b'\\x1b'\n");
    await expect(claudeChat.getByText("Starting with the tokenizer")).toBeVisible();
    await expect(claudeChat.getByText("[Request interrupted by user]")).toHaveCount(0);
    // Idle again: the slot is Send's, and nothing resized the PTY.
    await expect(claudeChat.getByRole("button", { name: "Stop" })).toHaveCount(0);
    expect(ptySize(claude)).toBe(sizeBeforeStop);

    // A turn stopped in the TUI ends the same way.
    core("keys", claude, "w");
    await expect(claudeChat.getByText("Looking at the lexer")).toBeVisible({ timeout: 15_000 });
    await expect(claudeChat.getByRole("button", { name: "Stop" })).toBeVisible();
    core("keys", claude, "esc");
    await expect(claudeChat.getByRole("note").filter({ hasText: "Stopped" })).toHaveCount(2, {
      timeout: 15_000,
    });

    // Codex keeps no partial reply of a stopped turn, only `turn_aborted`: Chat shows the Stopped notice.
    const codexChat = await openChat(page, "pane-codex");
    await expect(codexChat.getByText("Starting with the tokenizer")).toBeVisible({
      timeout: 15_000,
    });
    await codexChat.getByRole("button", { name: "Stop" }).click();
    await expect(codexChat.getByRole("note").filter({ hasText: "Stopped" })).toBeVisible({
      timeout: 15_000,
    });
    expect(keys("codex")).toBe("b'\\x1b'\n");

    // An agent that keeps working: core answers that it did not stop, and Chat offers the terminal.
    const stubbornChat = await openChat(page, "pane-stubborn");
    await expect(stubbornChat.getByText("Starting with the tokenizer")).toBeVisible({
      timeout: 15_000,
    });
    await stubbornChat.getByRole("button", { name: "Stop" }).click();
    await expect(
      page.getByText("Stop didn't take effect: the agent is still working."),
    ).toBeVisible({ timeout: 15_000 });
    expect(keys("stubborn")).toBe("b'\\x1b'\n");
    await page.getByRole("button", { name: "Open in terminal" }).click();
    await expect(
      page.locator('[data-layout-pane="pane-stubborn"] [data-slot="pane-card-chat"]'),
    ).toHaveCount(0);
  } finally {
    await local?.dispose();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // The core may already be gone; the root is removed either way.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

/** Switches a pane to Chat once its agent's status reaches the Inbox, and returns the Chat layer. */
async function openChat(page: Page, pane: string): Promise<Locator> {
  const card = page.locator(`[data-layout-pane="${pane}"]`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    await card.getByRole("button", { name: "Pane menu" }).click();
    await expect(page.getByRole("menuitemradio", { name: /Chat/ })).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByRole("menuitemradio", { name: /Chat/ }).click();
  return card.locator('[data-slot="pane-card-chat"]');
}
