import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// End-to-end verification of ADR-0086 draft protection (SIGO-1037, revised decision 0119 §8):
// - Sending from Chat while user-typed text sits in the terminal input opens the confirmation dialog
//   displaying the terminal draft without sending any keys to herdr-core.
// - "Open terminal" switches to Terminal view leaving the terminal draft intact and preserving the
//   pending message in Chat's composer.
// - "Replace and send" clears the terminal draft and delivers only the Chat message.
// - After Stop hands back an unanswered message (Claude Code), resending from Chat clears the
//   returned terminal input automatically without popping the confirmation dialog.

const hc = process.env.SIGO_TEST_HC;

const DRAFT_AGENT = String.raw`
import json, os, sys, time, tty
root, session = sys.argv[1], sys.argv[2]
os.makedirs(root + '/.claude/sessions', exist_ok=True)
os.makedirs(root + '/.claude/projects/-work-app', exist_ok=True)
transcript = root + '/.claude/projects/-work-app/' + session + '.jsonl'
with open(root + '/.claude/sessions/' + str(os.getpid()) + '.json', 'w') as f:
    json.dump({'pid': os.getpid(), 'sessionId': session, 'cwd': '/work/app', 'version': '2.1.345'}, f)

def append(record):
    with open(transcript, 'a') as f:
        f.write(json.dumps(record) + '\n')

append({'type': 'user', 'uuid': 'init-u1', 'isSidechain': False, 'message': {'role': 'user', 'content': 'ready'}})
append({'type': 'assistant', 'uuid': 'init-a1', 'isSidechain': False, 'message': {'id': 'msg_init', 'role': 'assistant', 'content': [{'type': 'text', 'text': 'Standing by.'}]}})

fd = sys.stdin.fileno()
tty.setraw(fd)
buf = ''
working = False
pending_user = ''
seq = 0

def report(state):
    os.write(1, ('\x1b]7501;state=' + state + ':app=claude-code\x1b\\').encode())

def draw():
    rule = '\u2500' * 40
    screen = '\x1b[2J\x1b[H  Claude Code v2.1.345\r\n  /work/app\r\n\r\n' + rule + '\r\n\u276f ' + buf + '\r\n' + rule + '\r\n  ? for shortcuts\r\n'
    os.write(1, screen.encode())

report('idle')
draw()

while True:
    raw = os.read(fd, 4096)
    if not raw:
        break
    # Strip bracketed paste wrappers (\x1b[200~ / \x1b[201~) sent by terminal.send.
    text = raw.decode('utf-8', 'ignore').replace('\x1b[200~', '').replace('\x1b[201~', '')
    for ch in text:
        if ch == '\x15':
            buf = ''
        elif ch == '\x1b':
            if working:
                working = False
                buf = pending_user
                report('idle')
        elif ch in ('\r', '\n'):
            submitted = buf.strip()
            buf = ''
            if submitted:
                seq += 1
                if submitted == 'start slow task' and not pending_user:
                    pending_user = submitted
                    working = True
                    append({'type': 'user', 'uuid': 'u-' + str(seq), 'isSidechain': False, 'message': {'role': 'user', 'content': submitted}})
                    # Allow the 250ms transcript tail to deliver the user entry before Stop appears.
                    time.sleep(0.4)
                    report('working')
                else:
                    pending_user = ''
                    working = False
                    append({'type': 'user', 'uuid': 'u-' + str(seq), 'isSidechain': False, 'message': {'role': 'user', 'content': submitted}})
                    append({'type': 'assistant', 'uuid': 'a-' + str(seq), 'isSidechain': False, 'message': {'id': 'msg_' + str(seq), 'role': 'assistant', 'content': [{'type': 'text', 'text': 'Received: ' + submitted}]}})
                    report('idle')
        elif ch == '\x7f':
            buf = buf[:-1]
        elif ch >= ' ':
            buf += ch
    draw()
`;

test("Draft guard confirms before replacing terminal draft, preserves drafts on Open terminal, and skips prompt after Stop hand-back (SIGO-1037)", async ({
  page,
}) => {
  test.skip(!hc, "Real-core test: set SIGO_TEST_HC to an hc binary.");
  test.setTimeout(90_000);

  const root = mkdtempSync("/tmp/sigo-draft-guard-");
  const environment = {
    ...process.env,
    HOME: root,
    SIGO_CLAUDE_HOME: join(root, ".claude"),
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
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "draft-agent.py"), DRAFT_AGENT);

    const sessionId = "00000000-0000-4000-8000-000000001037";
    const claude = (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "claude",
          "python3",
          "-u",
          join(root, "bin", "draft-agent.py"),
          root,
          sessionId,
        ),
      ) as { address: string }
    ).address;

    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-draft",
            name: "DraftGuard",
            folder: root,
            tabs: [
              {
                id: "tab-draft",
                name: "Main",
                root: {
                  type: "block",
                  id: "pane-claude",
                  content: { terminal: claude },
                },
              },
            ],
          },
        ],
      },
    });

    local = await startLocalEnvironment({ root, coreSocket: environment.HC_SOCKET });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(local.href);

    const pane = page.locator('[data-layout-pane="pane-claude"]');
    await expect(pane).toBeVisible({ timeout: 15_000 });

    // Switch the Claude pane into Chat view.
    await expect(async () => {
      const chatTab = pane.getByRole("tab", { name: "Chat" });
      await expect(chatTab).toBeVisible({ timeout: 1000 });
      await chatTab.click();
    }).toPass({ timeout: 20_000 });

    const chatBody = pane.locator('[data-slot="pane-card-chat"]');
    await expect(chatBody.getByText("Standing by.")).toBeVisible({ timeout: 15_000 });

    // 1. Type an unsent draft in the terminal input line (no Enter).
    core("keys", claude, ..."half typed".split("").map((ch) => (ch === " " ? "space" : ch)));
    await expect(async () => {
      const screen = core("read", claude, "--lines", "0");
      expect(screen).toContain("❯ half typed");
    }).toPass({ timeout: 10_000 });

    // 2. Attempt to send a Chat message -> confirmation dialog appears with the terminal draft.
    const composer = chatBody.getByRole("textbox", { name: /Message/ });
    await composer.fill("message from chat");
    await composer.press("Enter");

    const dialog = page.locator('[data-slot="chat-draft-guard-dialog"]');
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(dialog.locator('[data-slot="chat-draft-guard-text"]')).toHaveText("half typed");

    // 3. Click "Open terminal" -> switches to Terminal view, keeps terminal draft untouched,
    //    and preserves the pending Chat message in the composer.
    await dialog.getByRole("button", { name: "Open terminal" }).click();
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(chatBody).toBeHidden({ timeout: 10_000 });
    expect(core("read", claude, "--lines", "0")).toContain("❯ half typed");

    // Switch back to Chat and verify the composer still holds "message from chat".
    await pane.getByRole("tab", { name: "Chat" }).click();
    await expect(chatBody).toBeVisible({ timeout: 10_000 });
    await expect(composer).toHaveValue("message from chat");

    // 4. Send again and click "Replace and send" -> clears terminal draft and delivers ONLY Chat text.
    await chatBody.getByRole("button", { name: "Send" }).click();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole("button", { name: "Replace and send" }).click();
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(chatBody.getByText("Received: message from chat")).toBeVisible({
      timeout: 15_000,
    });
    await expect(composer).toHaveValue("");

    // 5. Stop -> hand-back -> resend does NOT open the draft confirmation dialog!
    await composer.fill("start slow task");
    await composer.press("Enter");
    await expect(chatBody.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 15_000 });
    await chatBody.getByRole("button", { name: "Stop" }).click();

    // Agent handed "start slow task" back into BOTH its terminal input and Chat's composer.
    await expect(composer).toHaveValue("start slow task", { timeout: 15_000 });
    await expect(async () => {
      const screen = core("read", claude, "--lines", "0");
      expect(screen).toContain("❯ start slow task");
    }).toPass({ timeout: 10_000 });

    // Resend immediately -> clears the returned terminal draft automatically without prompting!
    await chatBody.getByRole("button", { name: "Send" }).click();
    await expect(chatBody.getByText("Received: start slow task")).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toHaveCount(0);
    await expect(composer).toHaveValue("");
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
