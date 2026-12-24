import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import {
  agentRecord,
  startWebChatCore,
  toolResultRecord,
  userRecord,
  type WebChatAgent,
} from "./web-chat-agent.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";
import { openTerminal } from "./web-terminal-page.ts";

// Claude Code answered on the first page of the browser workbench (SIGO-1281). Its options are read from the
// conversation, and the answer reaches only the question that was on screen.

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });

/** What Claude Code reports for every request, whatever it asks. */
const SAID = Buffer.from("Claude Code needs your attention").toString("base64");

let root: string;
let core: ReturnType<typeof startWebChatCore>;
let linked: LinkedEnvironment;
const pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hb-web-inbox-claude-");
  core = startWebChatCore(root, hc!);
  linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
});

test.afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

const cards = (page: Page) => page.locator('[data-slot="waiting-card"]');
const card = (page: Page, agent: WebChatAgent) =>
  page.locator(`[data-slot="waiting-card"][data-terminal-id="${agent.address}"]`);
const option = (page: Page, agent: WebChatAgent, name: string | RegExp) =>
  card(page, agent).getByRole("button", { name });

async function openPage(browser: Browser) {
  const page = await (await browser.newContext()).newPage();
  pages.push(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible({
    timeout: 20_000,
  });
  return page;
}

async function openHome(browser: Browser) {
  const page = await openPage(browser);
  await sidebarOf(page).getByRole("link", { name: "My computers" }).click();
  await expect(page.locator('[data-slot="home-inbox"]')).toBeVisible();
  return page;
}

/** Starts an agent in a Space: the Inbox leaves out terminals that are in none. */
async function startAgent(...args: Parameters<typeof core.agent>) {
  const agent = core.agent(...args);
  await writeSpaces(core.socketPath, [space("work", agent.address)]);
  return agent;
}

const ask = (id: string, question: string, options: readonly string[]) =>
  agentRecord(id, {
    type: "tool_use",
    id,
    name: "AskUserQuestion",
    input: {
      questions: [
        {
          question,
          header: "Branch",
          multiSelect: false,
          options: options.map((label) => ({ label, description: "" })),
        },
      ],
    },
  });

test("a permission of Claude Code is answered on the first page", async ({ browser }) => {
  const token = "00000000-0000-4000-9000-000000000001";
  const agent = await startAgent(
    [userRecord("u1", "Test it")],
    "--label",
    `sigo.claude-chat=${token}`,
  );
  const page = await openHome(browser);
  const reports = join(linked.env.SIGO_STATE_DIR!, "codex-chat");
  mkdirSync(reports, { recursive: true });
  writeFileSync(
    join(reports, `claude-${token}.permission.json`),
    JSON.stringify({
      hook_event_name: "PermissionRequest",
      session_id: agent.session,
      tool_name: "Bash",
      tool_input: { command: "pnpm test", description: "Run the tests?" },
    }),
  );
  agent.report(`blocked:kind=permission:msg=${SAID}`);

  await expect(card(page, agent)).toContainText("Run the tests?", { timeout: 20_000 });
  await expect(card(page, agent)).toContainText("pnpm test");
  // It is announced and takes no focus, so a stray key answers nothing (decision 0186).
  await expect(page.locator('[data-slot="inbox-announcements"]')).toContainText("Run the tests?");
  await page.keyboard.press("1");
  await page.keyboard.press("Enter");
  await expect(card(page, agent)).toBeVisible();
  await expect(card(page, agent).locator(":focus")).toHaveCount(0);
  await expect(option(page, agent, "Open terminal")).toBeVisible();
  await option(page, agent, "1 Yes").click();
  await expect(card(page, agent)).toHaveCount(0);
  await expect.poll(() => agent.answers(), { timeout: 20_000 }).toEqual(["1"]);
  await expect(cards(page)).toHaveCount(0);
});

test("an answer never reaches another question that came up within the same request", async ({
  browser,
}) => {
  const agent = await startAgent([userRecord("u1", "Release it")]);
  const page = await openHome(browser);
  agent.append(ask("ask1", "Which branch?", ["main", "release"]));
  agent.report(`blocked:kind=question:msg=${SAID}`);
  await expect(card(page, agent)).toContainText("Which branch?", { timeout: 20_000 });
  await option(page, agent, /release/).click();
  await expect(card(page, agent)).toHaveCount(0);

  // The agent asks again without working in between, so the computer still reports the same request.
  agent.append(
    toolResultRecord("r1", "ask1", "main"),
    ask("ask2", "Delete which branch?", ["old", "main"]),
  );
  await expect(card(page, agent)).toContainText("Delete which branch?", { timeout: 4_000 });
  await expect(page.getByText("Not sent. The agent asks something else now.")).toBeVisible({
    timeout: 20_000,
  });
  expect(agent.answers()).toEqual([]);

  await option(page, agent, /old/).click();
  await expect.poll(() => agent.answers(), { timeout: 20_000 }).toEqual(["1"]);
});

test("a question answered in another browser says so before it leaves", async ({ browser }) => {
  const agent = await startAgent([userRecord("u1", "Name it")]);
  const page = await openHome(browser);
  const other = await openPage(browser);
  await openTerminal(other, agent.address);
  await other.getByRole("tab", { name: "Chat" }).click();
  agent.append(ask("ask3", "Which name?", ["Harbor", "Pier"]));
  agent.report(`blocked:kind=question:msg=${SAID}`);
  await expect(option(page, agent, /Harbor/)).toBeVisible({ timeout: 20_000 });
  await other.getByRole("button", { name: /Pier/ }).click();
  await expect(card(page, agent).getByRole("status")).toContainText("Answered on");
  await expect(card(page, agent)).toHaveCount(0, { timeout: 10_000 });
  expect(agent.answers()).toEqual(["2"]);
});
