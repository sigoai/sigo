import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { startWebChatCore, userRecord } from "./web-chat-agent.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// The sidebar opens the agent that waits. Its Chat shows and answers the current question.

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });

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

/** Starts an agent in a Space: the Inbox leaves out terminals that are in none. */
async function startAgent(...args: Parameters<typeof core.agent>) {
  const agent = core.agent(...args);
  await writeSpaces(core.socketPath, [space("work", agent.address)]);
  return agent;
}

test("the sidebar opens a Claude Code permission request in Chat", async ({ browser }) => {
  const token = "00000000-0000-4000-9000-000000000001";
  const agent = await startAgent(
    [userRecord("u1", "Test it")],
    "--label",
    `sigo.claude-chat=${token}`,
  );
  const page = await openPage(browser);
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
  agent.ask({
    question: "Do you want to proceed?",
    command: "pnpm test",
    options: [{ label: "Yes" }, { label: "No" }],
  });

  const waiting = sidebarOf(page).getByRole("region", { name: "Needs you" });
  const row = waiting.locator(`[data-terminal-id="${agent.address}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  await page.getByRole("button", { name: "Show chat" }).click();
  const request = page.getByRole("region", { name: "Waiting for reply" });
  await expect(request).toContainText("pnpm test", { timeout: 20_000 });
  await request.getByRole("button", { name: "Yes", exact: true }).click();
  await expect.poll(() => agent.answers(), { timeout: 20_000 }).toEqual(["Yes"]);
  await expect(request).toHaveCount(0);
});
