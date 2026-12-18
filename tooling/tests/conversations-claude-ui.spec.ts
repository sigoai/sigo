import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { terminalInboxSchema, type InboxRequest } from "../../contexts/terminals/src/contract.ts";
import { FAKE_CLAUDE, FAKE_CLAUDE_SESSION_ID } from "./conversations-channel.ts";
import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Chat view in the workbench (SIGO-490): a Claude terminal's pane switches to Chat and shows the
// transcript, streaming new entries, and its composer types into the same terminal; plain terminals and other agents
// keep Chat disabled with a reason.
// Switching to Chat and back never resizes or re-claims the terminal (ADR-0012).
// A blocked request shows as a card answered through Quick reply; answered elsewhere, it settles first (decision 0092).
// Assistant text renders as chat-sized Markdown and a compaction summary as a collapsed boundary (decision 0089).

// Claude's own record shapes: the auto-compaction summary is a user-role record flagged `isCompactSummary`.
const MARKDOWN_RECORDS = [
  {
    type: "user",
    uuid: "compact-1",
    isSidechain: false,
    isCompactSummary: true,
    timestamp: "2026-12-09T04:40:00.000Z",
    message: { role: "user", content: "Kept summary of **earlier work**" },
  },
  {
    type: "assistant",
    uuid: "markdown-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:00.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "## Result\n\n- **done**\n\n```ts\nconst x = 1;\n```" }],
    },
  },
  // A failed command and a file read, as Claude writes tool calls and their results (decision 0088).
  {
    type: "assistant",
    uuid: "tool-call-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:10.000Z",
    message: {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_e2e_1", name: "Bash", input: { command: "pnpm test" } },
      ],
    },
  },
  {
    type: "user",
    uuid: "tool-result-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:31.000Z",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_e2e_1",
          content: "Exit code 1\n FAIL  a.test.ts › keeps rows\n3 tests failed",
          is_error: true,
        },
      ],
    },
    toolUseResult: "Error: Exit code 1",
  },
  {
    type: "assistant",
    uuid: "tool-call-2",
    isSidechain: false,
    cwd: "/w",
    timestamp: "2026-12-09T04:41:40.000Z",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_e2e_2",
          name: "Read",
          input: { file_path: "/w/apps/web/a.ts" },
        },
      ],
    },
  },
  {
    type: "user",
    uuid: "tool-result-2",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:41.000Z",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_e2e_2", content: "12\tconst x = 1;" }],
    },
    toolUseResult: {
      type: "text",
      file: {
        filePath: "/w/apps/web/a.ts",
        content: "const x = 1;\n",
        numLines: 1,
        startLine: 12,
        totalLines: 40,
      },
    },
  },
  // A subagent the agent waited for: its Agent call, then the result with its report, tool count and time
  // (decision 0089). What the subagent did is in its own file (SUBAGENT_RECORDS).
  {
    type: "assistant",
    uuid: "agent-call-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:42.000Z",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_e2e_agent",
          name: "Agent",
          input: {
            description: "Map transcript records",
            subagent_type: "Explore",
            prompt: "List every record kind.",
          },
        },
      ],
    },
  },
  {
    type: "user",
    uuid: "agent-result-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:49.000Z",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_e2e_agent",
          content: [{ type: "text", text: "[Subagent hand-back] Found 7 record kinds." }],
        },
      ],
    },
    toolUseResult: {
      status: "completed",
      agentId: "e2e",
      agentType: "Explore",
      content: [{ type: "text", text: "Found 7 record kinds." }],
      totalToolUseCount: 2,
      totalDurationMs: 12_000,
    },
  },
  // A message the user sent while the agent worked: Claude delivers it as a queued-command attachment.
  {
    type: "attachment",
    uuid: "queued-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:41:50.000Z",
    attachment: {
      type: "queued_command",
      prompt: "Also check the logs",
      origin: { kind: "human" },
      commandMode: "prompt",
    },
  },
  {
    type: "assistant",
    uuid: "long-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:42:00.000Z",
    message: {
      role: "assistant",
      // Long enough that the Chat list scrolls in any pane size.
      content: [
        {
          type: "text",
          text: Array.from(
            { length: 60 },
            (_, index) => `${index + 1}. Checked step ${index + 1}`,
          ).join("\n"),
        },
      ],
    },
  },
  // A background task finishing: Claude writes it as a user-role task notification, which is not the user's message.
  {
    type: "user",
    uuid: "task-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:43:00.000Z",
    origin: { kind: "task-notification" },
    message: {
      role: "user",
      content:
        '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "Run the suite" completed (exit code 0)</summary>\n</task-notification>',
    },
  },
  // A slash command and what it printed, both user-role records in Claude's own markup.
  {
    type: "user",
    uuid: "command-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:43:10.000Z",
    message: {
      role: "user",
      content:
        "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>",
    },
  },
  {
    type: "user",
    uuid: "command-output-1",
    isSidechain: false,
    timestamp: "2026-12-09T04:43:11.000Z",
    message: {
      role: "user",
      content: "<local-command-stdout>Set model to Opus</local-command-stdout>",
    },
  },
];

/** The subagent's own file, which Claude writes next to the transcript: sidechain records of its tools. */
const SUBAGENT_RECORDS = [
  {
    type: "assistant",
    uuid: "sub-call-1",
    isSidechain: true,
    message: {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_sub_1", name: "Bash", input: { command: "rg -n type" } },
      ],
    },
  },
  {
    type: "user",
    uuid: "sub-result-1",
    isSidechain: true,
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_sub_1", content: "a.jsonl:1:x\n7 kinds" },
      ],
    },
  },
  {
    type: "assistant",
    uuid: "sub-call-2",
    isSidechain: true,
    message: {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_sub_2", name: "Read", input: { file_path: "/w/notes.md" } },
      ],
    },
  },
];

const FIXTURE = new URL(
  "../../contexts/conversations/test/fixtures/claude-real-shape.jsonl",
  import.meta.url,
);

test("Pane menu switches a Claude terminal to Chat and back; other terminals keep it disabled", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-chat-ui-");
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
    writeFileSync(join(root, "bin", "fake-claude.py"), FAKE_CLAUDE);
    copyFileSync(FIXTURE, join(root, "fixture.jsonl"));
    // A command of the user's own, which the composer's `/` menu offers with Claude Code's built-ins.
    mkdirSync(join(root, ".claude", "commands"), { recursive: true });
    writeFileSync(
      join(root, ".claude", "commands", "standup.md"),
      "---\ndescription: Write my standup\n---\nSummarize yesterday.\n",
    );
    // The read file exists on this computer, so Chat's Open file can show it in the file peek.
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    writeFileSync(
      join(root, "apps", "web", "a.ts"),
      Array.from({ length: 40 }, (_, index) =>
        index === 11 ? "const x = 1;" : `// ${index + 1}`,
      ).join("\n"),
    );
    const subagents = join(
      root,
      ".claude",
      "projects",
      "-work-app",
      FAKE_CLAUDE_SESSION_ID,
      "subagents",
    );
    mkdirSync(subagents, { recursive: true });
    writeFileSync(
      join(subagents, "agent-e2e.jsonl"),
      SUBAGENT_RECORDS.map((record) => `${JSON.stringify(record)}\n`).join(""),
    );
    writeFileSync(
      join(subagents, "agent-e2e.meta.json"),
      JSON.stringify({ agentType: "Explore", toolUseId: "toolu_e2e_agent", finished: true }),
    );
    appendFileSync(
      join(root, "fixture.jsonl"),
      MARKDOWN_RECORDS.map(
        (record) => `${JSON.stringify(record).replaceAll('"/w', `"${root}`)}\n`,
      ).join(""),
    );
    const run = (...args: string[]) =>
      (
        JSON.parse(core("run", "--bg", "--no-parent", "--no-notify", ...args)) as {
          address: string;
        }
      ).address;
    const claude = run(
      "--name",
      "claude",
      "python3",
      "-u",
      join(root, "bin", "fake-claude.py"),
      root,
      join(root, "fixture.jsonl"),
      FAKE_CLAUDE_SESSION_ID,
    );
    const plain = run("--name", "plain", "python3", "-c", "import time; time.sleep(600)");
    const codex = run(
      "--name",
      "codex",
      "python3",
      "-u",
      join(root, "bin", "fake-claude.py"),
      root,
      join(root, "fixture.jsonl"),
      FAKE_CLAUDE_SESSION_ID,
      "codex",
      "no-pid-file",
    );
    const doc = (await layoutRpc(environment.HC_SOCKET, "doc.get")).result as { version: number };
    await layoutRpc(environment.HC_SOCKET, "doc.set", {
      version: doc.version,
      value: {
        spaces: [
          {
            id: "space-chat",
            name: "Chat",
            folder: root,
            tabs: [
              {
                id: "tab-chat",
                name: "Main",
                root: {
                  type: "row",
                  id: "tab-chat",
                  children: [
                    { id: "pane-claude", type: "block", content: { terminal: claude } },
                    { id: "pane-plain", type: "block", content: { terminal: plain } },
                    { id: "pane-codex", type: "block", content: { terminal: codex } },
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);

    const plainPane = page.locator('[data-layout-pane="pane-plain"]');
    await expect(plainPane).toBeVisible({ timeout: 15_000 });
    await plainPane.getByRole("button", { name: "Pane menu" }).click();
    await expect(page.getByRole("menuitemradio", { name: /Chat/ })).toBeDisabled();
    await expect(page.getByRole("menuitemradio", { name: /Chat/ })).toContainText(
      "Regular terminals have no chat history",
    );
    await page.keyboard.press("Escape");

    // A Codex typed into the terminal in default daemon mode: Chat can be opened and explains why daemon mode is
    // unavailable, telling the user to start Codex from Sigo or run `codex --no-daemon`.
    const codexPane = page.locator('[data-layout-pane="pane-codex"]');
    await expect(async () => {
      await codexPane.getByRole("button", { name: "Pane menu" }).click();
      await expect(page.getByRole("menuitemradio", { name: /Chat/ })).toBeEnabled({
        timeout: 1000,
      });
    }).toPass({ timeout: 20_000 });
    await page.getByRole("menuitemradio", { name: /Chat/ }).click();
    await expect(codexPane.locator('[data-slot="pane-card-chat"]')).toContainText(
      "Codex is running in daemon mode, so Chat cannot match this terminal to its conversation. Start Codex from Sigo or run codex --no-daemon. The terminal view still works.",
      { timeout: 15_000 },
    );
    await codexPane.getByRole("tab", { name: "Terminal" }).click();

    const claudePane = page.locator('[data-layout-pane="pane-claude"]');
    await expect(claudePane).toBeVisible();
    const ptySize = () => {
      const { cols, rows } = JSON.parse(core("get", claude, "--json")) as {
        cols: number;
        rows: number;
      };
      return `${cols}x${rows}`;
    };
    // Opening the pane may size the terminal (size follows attention); let that settle, then Chat must not change it.
    await page.waitForTimeout(1500);
    const sizeBeforeChat = ptySize();
    // The fake reports `app=claude-code` right after start; Chat enables once the status reaches the Inbox.
    await expect(async () => {
      await claudePane.getByRole("button", { name: "Pane menu" }).click();
      await expect(page.getByRole("menuitemradio", { name: /Chat/ })).toBeEnabled({
        timeout: 1000,
      });
    }).toPass({ timeout: 20_000 });
    await page.getByRole("menuitemradio", { name: /Chat/ }).click();

    await expect(claudePane.getByText("[redacted user text]").first()).toBeVisible({
      timeout: 15_000,
    });
    const chatLayer = claudePane.locator('[data-slot="pane-card-chat"]');
    // The title row holds the Terminal | Chat switch wherever Chat exists (decision 0115); terminals without Chat have none.
    const viewSwitch = claudePane.getByRole("tablist", { name: "View" });
    await expect(viewSwitch.getByRole("tab", { name: "Chat" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(plainPane.getByRole("tablist", { name: "View" })).toHaveCount(0);
    await claudePane
      .locator('[data-slot="pane-card-head"]')
      .screenshot({ path: test.info().outputPath("pane-view-switch.png") });
    const boundary = chatLayer.getByRole("button", { name: /^Context compacted · \d\d:\d\d$/ });
    await expect(boundary).toHaveAttribute("aria-expanded", "false");
    await boundary.click();
    await expect(
      chatLayer.getByRole("region", { name: "Summary kept after compaction" }).locator("strong"),
    ).toHaveText("earlier work");
    // The agent's text stays where it was written, with no Worked for fold (decision 0150).
    // The background strip handles completed tasks, so the stream omits their notices (decision 0136).
    await expect(chatLayer.getByText("Checked step 60", { exact: true })).toBeAttached();
    await expect(chatLayer.getByText("Also check the logs", { exact: true })).toBeAttached();
    await expect(chatLayer.getByText(/"Run the suite" completed/)).toHaveCount(0);
    await expect(chatLayer.getByRole("note")).toHaveText([
      /^\/model opus · Set model to Opus\d\d:\d\d$/,
    ]);
    await expect(chatLayer.getByText(/<(task-notification|command-name)>/)).toHaveCount(0);
    await expect(chatLayer.getByRole("button", { name: /^Worked for \d/ })).toHaveCount(0);
    await expect(chatLayer.getByRole("heading", { name: "Result" })).toBeVisible();
    await expect(chatLayer.locator("strong", { hasText: "done" })).toBeVisible();
    await expect(
      chatLayer.getByRole("figure").getByRole("button", { name: "Copy code" }),
    ).toBeVisible();
    // A subagent is one group with its type, task, tool count and time; opened, its tools and report (decision 0089).
    const subagent = chatLayer.getByRole("region", { name: "Subagent Explore, done" });
    await expect(subagent).toContainText("Map transcript records");
    await expect(subagent).toContainText("2 tools · 12 s");
    await subagent.getByRole("button", { name: /^Explore/ }).click();
    await expect(subagent).toContainText("rg -n type7 kinds");
    await expect(subagent).toContainText("Found 7 record kinds.");
    await expect(subagent).not.toContainText("Subagent hand-back");
    // Tool calls in a row fold into one line that says what ran and keeps the failure visible (decisions 0101, 0150);
    // opened, each call is a row in the past tense whose failure names only its outcome (decision 0151), and it
    // opens in place to its output.
    const group = chatLayer
      .getByRole("button", { name: /^Ran 1 command, read 1 file\s*\(1 failed\)$/ })
      .last();
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await group.click();
    const failed = chatLayer.getByRole("button", {
      name: /^Ran\s*pnpm test\s*Exit 1 · 3 tests failed\s*, failed$/,
    });
    await failed.click();
    await expect(chatLayer.getByRole("region", { name: "Command output" })).toContainText(
      "FAIL  a.test.ts",
    );
    await expect(chatLayer.getByText("· 21 s")).toBeVisible();
    const read = chatLayer.getByRole("button", {
      name: /^Read\s*apps\/web\/a\.ts · 40 lines\s*, done$/,
    });
    await read.click();
    await expect(chatLayer.getByRole("region", { name: "File excerpt" })).toContainText(
      "12const x = 1;",
    );
    await expect(chatLayer.getByText("Lines 12\u201312 of 40")).toBeVisible();
    await chatLayer.screenshot({ path: test.info().outputPath("chat-tool-rows.png") });
    // Open file shows the whole file in the peek, resolved on the terminal's computer (decision 0088).
    await chatLayer.getByRole("button", { name: "Open file" }).click();
    const peek = page.locator('[data-slot="file-peek"]');
    await expect(peek.getByRole("heading", { name: "a.ts" })).toBeVisible({ timeout: 10_000 });
    await expect(peek.getByRole("region", { name: "File content" })).toContainText("const x = 1;");
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);
    // The composer types into the same terminal (paste plus Enter); the agent's transcript then shows the message (ADR-0012).
    const composer = chatLayer.getByRole("textbox", { name: "Message Claude Code" });
    await composer.fill("hello from chat");
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    await expect(chatLayer.getByText("hello from chat")).toBeVisible({ timeout: 10_000 });
    // `@` offers files from the terminal's folder; the pick goes in as a path the agent reads (decision 0090).
    await composer.fill("Look at @a.ts");
    const picker = chatLayer.getByRole("listbox", { name: "Files matching a.ts" });
    await expect(picker.getByRole("option").first()).toContainText("a.tsapps/web", {
      timeout: 10_000,
    });
    await chatLayer.screenshot({ path: test.info().outputPath("chat-file-picker.png") });
    await composer.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(composer).toHaveValue(/^Look at @(\S*\/)?apps\/web\/a\.ts $/);
    // `@` alone lists the terminal's folder, and a path ending in `/` lists that folder, like Claude Code's own `@`.
    await composer.fill("@");
    await expect(
      chatLayer.getByRole("listbox", { name: "Files" }).getByRole("option").first(),
    ).toBeVisible({
      timeout: 10_000,
    });
    await composer.fill("@apps/");
    await expect(chatLayer.getByRole("option", { name: "web/" })).toBeVisible({ timeout: 10_000 });
    await composer.press("Enter");
    await expect(composer).toHaveValue("@apps/web/");
    await expect(chatLayer.getByRole("option", { name: "a.ts" })).toBeVisible({ timeout: 10_000 });
    await composer.press("Enter");
    await expect(composer).toHaveValue("@apps/web/a.ts ");
    await composer.fill("");
    // An attached image is saved next to the terminal; sending puts its path before the text (decision 0090).
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    await chatLayer
      .locator('[data-slot="chat-composer"] input[type="file"]')
      .setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: png });
    const preview = chatLayer.getByRole("img", { name: "Pasted image 1" });
    await expect(preview).toBeVisible({ timeout: 10_000 });
    // A broken image still shows its alt text; the preview must decode (a page policy can block object URLs).
    await expect
      .poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await composer.fill("see this");
    await composer.press("Enter");
    // The sent message shows its image and its text (0119 §8); the image is saved where the agent reads it.
    await expect(chatLayer.getByText("see this", { exact: true })).toBeVisible({ timeout: 10_000 });
    const saved = readdirSync(root, { recursive: true, encoding: "utf8" }).find((path) =>
      path.endsWith("sigo-chat.png"),
    );
    expect(saved && readFileSync(join(root, saved)).equals(png)).toBe(true);
    // `/` lists Claude Code's commands and the user's own; Enter runs one, as in Claude Code's own input.
    await composer.fill("/");
    const commands = chatLayer.getByRole("listbox", { name: "Commands" });
    await expect(commands.getByRole("option", { name: /^\/clear/ })).toBeVisible({
      timeout: 10_000,
    });
    await chatLayer.screenshot({ path: test.info().outputPath("chat-commands.png") });
    await composer.fill("/stand");
    await expect(commands.getByRole("option").first()).toHaveText("/standupWrite my standup");
    await composer.press("Enter");
    await expect(chatLayer.getByText("/standup", { exact: true })).toBeVisible({ timeout: 10_000 });
    // A command that opens a dialog brings up the terminal, where the dialog is.
    await composer.fill("/model");
    await composer.press("Enter");
    await expect(claudePane.locator('[data-slot="pane-card-chat"]')).toHaveCount(0);
    await claudePane.getByRole("button", { name: "Pane menu" }).click();
    await page.getByRole("menuitemradio", { name: /Chat/ }).click();
    // The typed command lands in the transcript too; wait for it, so the capsule below counts only the next entry.
    await expect(
      chatLayer.locator('[data-slot="chat-thread-list"]').getByText("/model", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });

    // Scrolled up, an appended entry does not pull the list down; a capsule counts it (decision 0091).
    const list = chatLayer.locator('[data-slot="chat-thread-list"]');
    expect(
      await list.evaluate((element) => element.scrollHeight > element.clientHeight * 1.5),
    ).toBe(true);
    // Wait until Chat has settled at the bottom, then scroll to top and let the async scroll event
    // and React's onScroll handler clear follow mode before appending the next transcript entry.
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await list.evaluate(
      (element) =>
        new Promise<void>((resolve) => {
          element.addEventListener("scroll", () => requestAnimationFrame(() => resolve()), {
            once: true,
          });
          element.scrollTop = 0;
        }),
    );
    // The agent appends to its transcript; the open Chat receives it without a refresh.
    core("keys", claude, "a", "enter");
    const capsule = chatLayer.getByRole("button", { name: /new messages?$/u });
    await expect(capsule).toContainText(/^\s*\d+ new messages?\s*$/u, { timeout: 10_000 });
    expect(await list.evaluate((element) => element.scrollTop)).toBe(0);
    await chatLayer.screenshot({ path: test.info().outputPath("chat-jump-to-latest.png") });
    await capsule.click();
    await expect(chatLayer.getByRole("button", { name: /new message/ })).toHaveCount(0);
    await expect(claudePane.getByText("appended reply")).toBeInViewport();
    // While the agent works, the live row names what it does now and times the round, with no token count (0120).
    core("keys", claude, "w", "enter");
    const strip = chatLayer.getByRole("region", { name: "Running" });
    await expect(strip).toContainText(/^Thinking\d+ s$/, { timeout: 15_000 });
    // Reading Chat never resizes the PTY (ADR-0012).
    expect(ptySize()).toBe(sizeBeforeChat);

    // Back to Terminal, from the title row's switch: the terminal was never unmounted, so returning neither re-claims nor
    // resizes it.
    await viewSwitch.getByRole("tab", { name: "Terminal" }).click();
    await expect(claudePane.locator('[data-slot="pane-card-chat"]')).toHaveCount(0);
    await expect(claudePane.locator('[data-slot="pane-card-content"]')).not.toHaveAttribute(
      "inert",
    );
    await page.waitForTimeout(1500);
    expect(ptySize()).toBe(sizeBeforeChat);

    // A request waiting on the user shows as a card in Chat; its keys go through Quick reply (ADR-0012, ADR-0007).
    await claudePane.getByRole("button", { name: "Pane menu" }).click();
    await page.getByRole("menuitemradio", { name: /Chat/ }).click();
    core("keys", claude, "b", "enter");
    const card = chatLayer.getByRole("region", { name: "Waiting for reply" });
    await expect(card).toContainText("Push to origin?", { timeout: 15_000 });
    // Blocked is not working: the request card replaces the strip.
    await expect(strip).toHaveCount(0);
    // The card carries the wait, so the pane's reply bar steps aside.
    await expect(claudePane.locator('[data-slot="pane-attention"]')).toHaveCount(0);
    // A message cannot slip into the waiting prompt: the composer refuses it until the request is answered
    // (decision 0117), and the text stays in the composer.
    await expect(composer).toHaveAttribute("placeholder", "Answer in the terminal to continue");
    await composer.fill("too early");
    await composer.press("Enter");
    await expect(chatLayer.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect(composer).toHaveValue("too early");
    await composer.fill("");
    await card.getByRole("button", { name: "Send Enter" }).click();
    await expect(card).toHaveCount(0, { timeout: 15_000 });
    // Answered here: the card just leaves, with no settled card.
    await expect(chatLayer.getByRole("region", { name: "Answered" })).toHaveCount(0);

    // Answered somewhere else first: the card turns neutral, says who answered and what, then leaves (decision 0092).
    core("keys", claude, "b", "enter");
    await expect(card).toBeVisible({ timeout: 15_000 });
    const owner = await local.owner();
    let request: InboxRequest | null | undefined;
    await expect(async () => {
      const inbox = terminalInboxSchema.parse(await (await owner("/api/inbox")).json());
      const blocked = inbox.entries.find(({ reference }) => reference.terminalId === claude);
      request = blocked?.state === "needs_you" ? blocked.request : undefined;
      expect(request).toBeTruthy();
    }).toPass({ timeout: 10_000 });
    // Not awaited yet: the receipt comes after a re-read, and the settled card only stays for a moment.
    const reply = owner("/api/inbox/reply", { request, input: { kind: "text", text: "go" } });
    const answered = chatLayer.getByRole("region", { name: "Answered" });
    await expect(answered.getByRole("status")).toHaveText("Answered on this computer · just now", {
      timeout: 15_000,
    });
    await expect(answered).toContainText("go");
    // The PTY now outgrows the pane, yet the covered terminal's viewport controls stay hidden under Chat.
    await expect(claudePane.getByRole("button", { name: "Fit view" })).toBeHidden();
    await answered.screenshot({ path: test.info().outputPath("chat-request-settled.png") });
    expect(await (await reply).json()).toMatchObject({ status: "sent" });
    // A Quick reply takes control as the replier (ADR-0007), so the PTY size after it is not Chat's to keep.
    await expect(answered).toHaveCount(0, { timeout: 10_000 });

    // After a turn Claude Code may draft the next message in its own input (decision 0127): Chat's empty field shows
    // the suggestion and Tab takes it. Chat reads it once the conversation moves on and the agent is free.
    core("keys", claude, "s", "enter");
    await composer.fill("thanks");
    await composer.press("Enter");
    await expect(composer).toHaveAttribute("placeholder", "run the tests", { timeout: 15_000 });
    await chatLayer.screenshot({ path: test.info().outputPath("chat-suggestion.png") });
    await composer.press("Tab");
    await expect(composer).toHaveValue("run the tests");
    await composer.fill("");

    // A long conversation opens on its latest page; scrolling up pages in earlier messages above, and what the user
    // was reading stays in view (ADR-0012).
    await claudePane.getByRole("button", { name: "Pane menu" }).click();
    await page.getByRole("menuitemradio", { name: /Terminal/ }).click();
    core("keys", claude, "p", "enter");
    await claudePane.getByRole("button", { name: "Pane menu" }).click();
    await page.getByRole("menuitemradio", { name: /Chat/ }).click();
    const note = (n: number) => chatLayer.getByText(`Earlier note ${n}`, { exact: true });
    // Switching views reuses the live subscription. Reload after the last note arrives to test a fresh page.
    await expect(note(250)).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(note(250)).toBeVisible({ timeout: 15_000 });
    await expect(note(50)).toHaveCount(0);
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(note(50)).toHaveCount(1, { timeout: 10_000 });
    await expect(note(51)).toBeInViewport();
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    // /clear moves Claude to a new conversation: Chat follows it under a divider, keeping the old one above.
    await composer.fill("/clear");
    await composer.press("Enter");
    const divider = chatLayer.getByRole("separator", { name: "New conversation" });
    await expect(divider).toBeVisible({ timeout: 10_000 });
    await composer.fill("after clear");
    await composer.press("Enter");
    const fresh = chatLayer.getByText("after clear", { exact: true });
    await expect(fresh).toBeVisible({ timeout: 10_000 });
    expect((await fresh.boundingBox())!.y).toBeGreaterThan((await divider.boundingBox())!.y);
    await expect(note(250)).toHaveCount(1);
    // A sent message shows at once (0119 §7) under the live row; reload only once Claude Code has recorded it.
    await expect(chatLayer.getByRole("region", { name: "Running" })).toHaveCount(0, {
      timeout: 10_000,
    });

    // The pane remembers Chat on this device: after a reload it opens on Chat again, on the conversation Claude is in.
    await page.reload();
    await expect(chatLayer.getByText("after clear", { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(note(250)).toHaveCount(0);
    // Plain terminals keep the default Terminal view.
    await expect(plainPane.locator('[data-slot="pane-card-chat"]')).toHaveCount(0);
  } finally {
    await local?.dispose();
    if (coreStarted) {
      try {
        core("server", "stop");
      } catch {
        // The core may already be gone.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
