import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_TASK_MUTATION,
  POST_TASK_COMMENT_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { createPaneRunner } from "./agent-pane-fixture.ts";
import { axeViolations } from "./axe-check.ts";
import { seedPresentedTask } from "./bot-store-seed.ts";
import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { compiledSigo, runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { next, openPlace, placeIcon, sidebarOf, type PlaceName } from "./web-shell-page.ts";

// The account Inbox in the browser workbench (SIGO-1281): three computers with real isolated cores behind the local
// Relay. The third one asks before a new browser connects.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const agentScript = fileURLToPath(new URL("./web-inbox-agent.py", import.meta.url));

let root: string;
let agents: string;
/** Comes first on the PATH of the Host daemons. */
let programs: string;
let site: AccountSite;
let owner: TestAccount;
let cores: Awaited<ReturnType<typeof startCore>>[] = [];
let studio: LinkedEnvironment;
let attic: LinkedEnvironment;
let guarded: LinkedEnvironment;
/** Terminal address by agent name. */
const addresses = new Map<string, string>();

/** Starts a core whose Space shows these agents, one tab each. */
async function startAgents(browser: Browser, name: string, names: string[], asksFirst = false) {
  const core = await startCore(join(root, `${name}-core`), `${name}-shell`);
  cores.push(core);
  const { runChild } = core;
  if (!runChild) throw new Error("The real core starts terminals.");
  for (const agent of names)
    addresses.set(agent, runChild(null, agent, ["python3", "-u", agentScript, agents, agent]));
  const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
  const tabs = names.map((agent) => ({
    id: `${agent}-tab`,
    name: agent,
    root: {
      id: `${agent}-pane`,
      type: "block",
      content: { terminal: addresses.get(agent) },
    },
  }));
  await layoutRpc(core.socketPath, "doc.set", {
    version,
    value: { spaces: [{ id: name, name, tabs }] },
  });
  return startLinkedEnvironment({
    browser,
    root: join(root, name),
    coreSocket: core.socketPath,
    account: { site, owner },
    env: { PATH: `${programs}:${process.env.PATH}`, SIGO_AGY_HOME: join(root, "agy-home") },
    ...(asksFirst && { newDevices: "default" as const }),
  });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hb-web-inbox-");
  agents = join(root, "agents");
  mkdirSync(agents);
  programs = join(root, "bin");
  mkdirSync(programs);
  // Chat reads an agent of Antigravity only when the installed program is a version that it knows.
  writeFileSync(join(programs, "agy"), '#!/bin/sh\n[ "$1" = --version ] && echo 1.6.0\n', {
    mode: 0o755,
  });
  site = await startAccountSite({ persistRoot: join(root, "service") });
  owner = await createTestAccount(await site.service.d1(), { name: "ada" });
  studio = await startAgents(browser, "studio", ["alpha", "beta", "gamma"]);
  attic = await startAgents(browser, "attic", ["delta"]);
  guarded = await startAgents(browser, "guarded", ["epsilon"], true);
});

test.afterAll(async () => {
  await cleanUp(
    () => guarded?.dispose(),
    () => attic?.dispose(),
    () => studio?.dispose(),
    () => site?.dispose(),
    ...cores.map((core) => () => core.stop()),
  );
  cores = [];
  rmSync(root, { recursive: true, force: true });
});

const tell = (agent: string, command: string) =>
  appendFileSync(join(agents, `${agent}.in`), `${command}\n`);
const typed = (agent: string) => readFileSync(join(agents, `${agent}.typed`), "utf8");

const inboxOf = (page: Page) => sidebarOf(page).locator('[data-slot="agents-list"]');
const group = (page: Page, label: string) =>
  inboxOf(page).getByRole("region", { name: label, exact: true });
const row = (page: Page, agent: string) =>
  inboxOf(page).locator('[data-slot="inbox-row"]').filter({ hasText: agent });
const card = (page: Page, agent: string) =>
  page.getByRole("list", { name: "Needs you" }).getByRole("listitem", { name: agent });

function access(computer: LinkedEnvironment) {
  const listed = runSigoCapture(computer.env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return z
    .object({
      policy: z.string(),
      devices: z.array(z.object({ id: z.string() })),
      pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
    })
    .parse(JSON.parse(listed.stdout));
}

async function openComputer(page: Page, computer: LinkedEnvironment) {
  await sidebarOf(page)
    .locator(
      `[data-slot="computer-branch"][data-environment-id="${computer.target.environmentId}"]`,
    )
    .getByRole("link")
    .first()
    .click();
}

/** A new page with the cards of what waits and, beside it, the agents of the computers that trust this browser. */
async function openHome(page: Page, ...agentNames: string[]) {
  await expect(async () => {
    await page.goto(
      `${site.webOrigin}/computers?service=${encodeURIComponent(site.service.origin.origin)}`,
    );
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    for (const agent of agentNames) await expect(row(page, agent)).toBeVisible({ timeout: 8_000 });
  }).toPass({ timeout: 40_000 });
}

const expectWaiting = (page: Page, place: PlaceName, count: number) =>
  expect(placeIcon(page, place)).toHaveAccessibleName(
    count === 0 ? place : `${place}, ${count} ${count === 1 ? "needs" : "need"} you`,
    { timeout: 20_000 },
  );

/** A signed-in browser on the first page that two computers trust, because the person opened both. */
async function openBrowser(browser: Browser) {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(site.entry);
  await openPlace(page, "Terminals");
  for (const computer of [studio, attic]) {
    await openComputer(page, computer);
    await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible(
      { timeout: 20_000 },
    );
  }
  await openHome(page, "alpha", "delta");
  return page;
}

test("agents of every trusted computer appear live, and one is answered on the first page", async ({
  browser,
}) => {
  const page = await openBrowser(browser);
  await page.evaluate(() => Reflect.set(window, "__samePage", true));
  await expect(group(page, "Working").locator('[data-slot="inbox-row"]')).toHaveCount(4);
  await expect(page.locator('[data-slot="home-inbox"]')).toContainText("Nothing needs you");

  tell("alpha", "done");
  await expect(group(page, "Done").locator('[data-slot="inbox-row"]')).toContainText("alpha");
  tell("delta", "ask");
  await expect(card(page, "delta")).toBeVisible({ timeout: 20_000 });
  await expect(card(page, "delta")).toContainText("Run this command?");
  await expect(card(page, "delta")).toContainText("touch probe.txt");
  await expect(group(page, "Needs you").locator('[data-slot="inbox-row"]')).toContainText("delta");
  await expectWaiting(page, "Terminals", 1);

  const yes = card(page, "delta").getByRole("button", { name: "Yes, run command" });
  await yes.click();
  await expect(card(page, "delta")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card(page, "delta")).toBeVisible();
  await page.waitForTimeout(6_000);
  expect(typed("delta")).toBe("");

  await yes.click();
  // The answer is not lost when another page comes in front while it can still be taken back.
  await openPlace(page, "Workspaces");
  await expect(page.getByText('Answered "Yes, run command"')).toBeVisible();
  await expect.poll(() => typed("delta"), { timeout: 20_000 }).toBe("\r");
  await expectWaiting(page, "Terminals", 0);
  await openPlace(page, "Terminals");
  await expect(group(page, "Working").locator('[data-slot="inbox-row"]')).toHaveCount(3);
  await expect(page.getByText('Answered "Yes, run command"')).toHaveCount(0);
  expect(typed("delta")).toBe("\r");
  expect(await page.evaluate(() => Reflect.get(window, "__samePage"))).toBe(true);
  // Following Inboxes asked the third computer for nothing.
  expect(access(guarded).pending).toEqual([]);

  // What the computer cannot read as a question is answered in the chat, on the agent's own screen.
  await openHome(page);
  tell("delta", "unclear");
  await expect(card(page, "delta")).toContainText("Pick one of these", { timeout: 20_000 });
  await expect(card(page, "delta").getByRole("group", { name: "Options" })).toHaveCount(0);
  await card(page, "delta").getByRole("button", { name: "Open" }).click();
  await expect(page).toHaveURL(/layoutTab=delta-tab/);
  tell("delta", "working");
  await page.context().close();
});

test("a question answered at the keyboard gives way to the next one, which the late answer does not reach", async ({
  browser,
}) => {
  const page = await openBrowser(browser);
  tell("delta", "chain");
  await expect(card(page, "delta")).toContainText("touch probe.txt", { timeout: 20_000 });
  // The page holds an answer before it sends it, so the keyboard is first although it comes second.
  await card(page, "delta").getByRole("button", { name: "Yes, run command" }).click();
  await expect(card(page, "delta")).toHaveCount(0);
  const pressed = await coreRpc(cores[1]!.socketPath, "terminal.keys", {
    terminal: addresses.get("delta"),
    keys: ["2"],
  });
  expect(pressed.error).toBeUndefined();
  await expect.poll(() => typed("delta").endsWith("2")).toBe(true);
  const before = typed("delta");

  await expect(card(page, "delta")).toContainText("touch second.txt", { timeout: 20_000 });
  await expect(page.getByText(/^(Answered|Sending) "Yes, run command"/)).toHaveCount(0, {
    timeout: 20_000,
  });
  expect(typed("delta")).toBe(before);

  await card(page, "delta").getByRole("button", { name: "Yes, run command" }).click();
  await expect.poll(() => typed("delta"), { timeout: 20_000 }).toBe(`${before}\r`);
  await page.context().close();
});

test("marks made in one browser show in another, and a row opens its terminal", async ({
  browser,
}) => {
  const first = await openBrowser(browser);
  const second = await openBrowser(browser);
  const menu = async (page: Page, agent: string, item: string) => {
    await row(page, agent).hover();
    await page.getByRole("button", { name: `More actions for ${agent}` }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await menu(first, "beta", "Pin");
  await expect(group(second, "Pinned")).toContainText("beta");
  await menu(second, "beta", "Unpin");
  await expect(group(first, "Pinned")).toHaveCount(0);
  await menu(first, "beta", "Mute");
  await expect(row(second, "beta").getByText("Muted")).toBeAttached();

  tell("gamma", "ask");
  await expect(group(second, "Needs you")).toContainText("gamma", { timeout: 20_000 });
  const title = row(second, "gamma").locator('[data-slot="inbox-title"]');
  await expect(title).toHaveAttribute("data-unread", "true");
  await menu(first, "gamma", "Mark as read");
  await expect(title).not.toHaveAttribute("data-unread", "true");
  await menu(first, "gamma", "Remind in 1 hour");
  await expect(group(second, "Snoozed")).toBeVisible();
  await expect(group(second, "Needs you").getByRole("link")).toHaveCount(0);
  await group(second, "Snoozed").getByRole("button").first().click();
  await menu(second, "gamma", "Cancel reminder");
  await expect(group(first, "Needs you")).toContainText("gamma");

  await row(first, "gamma").click();
  await expect(first).toHaveURL(/layoutTab=gamma-tab/);
  await expect(row(first, "gamma")).toHaveAttribute("aria-current", "page");
  // Another row of the same Space changes the tab: the page, and what it is connected to, stay.
  const spacePage = first.locator('[data-slot="space-page"]');
  await spacePage.evaluate((element) => Reflect.set(element, "__sameSpace", true));
  await row(first, "beta").click();
  await expect(first).toHaveURL(/layoutTab=beta-tab/);
  await expect(row(first, "beta")).toHaveAttribute("aria-current", "page");
  await expect(row(first, "gamma")).not.toHaveAttribute("aria-current", "page");
  const mark = first.locator('[data-tab-id="gamma-tab"] [data-slot="status-dot"]');
  await expect(mark).toHaveAttribute("data-tone", "attention");
  expect(await spacePage.evaluate((element) => Reflect.get(element, "__sameSpace"))).toBe(true);
  tell("gamma", "working");
  await expect(mark).toHaveAttribute("data-tone", "active", { timeout: 20_000 });
  await first.context().close();
  await second.context().close();
});

test("a new browser is approved over any page after comparing its code", async ({ browser }) => {
  const page = await openBrowser(browser);
  await openComputer(page, guarded);
  await expect.poll(() => access(guarded).pending, { timeout: 20_000 }).toHaveLength(1);
  const [mine] = access(guarded).pending;
  expect((await runDevicesAsync(guarded.env, "approve", mine!.deviceId.slice(0, 12))).code).toBe(0);
  await expect(row(page, "epsilon")).toBeVisible({ timeout: 30_000 });

  const newcomer = await (await browser.newContext()).newPage();
  await signInAs(newcomer, site.service, owner.sessionToken);
  await newcomer.goto(guarded.remoteHref);
  const code = newcomer.getByLabel("Verification code");
  await expect(code).toBeVisible({ timeout: 20_000 });
  const shown = (await code.textContent())?.trim() ?? "";

  const asks = inboxOf(page).locator('[data-slot="inbox-request"]');
  await expect(asks).toHaveCount(1, { timeout: 20_000 });
  const url = page.url();
  await next(page);
  const dialog = page.getByRole("dialog", { name: /^New device on / });
  await expect(dialog).toContainText(shown);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await asks.click();
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(
    newcomer.locator('[data-slot="computer-surface"][data-connected="true"]'),
  ).toBeVisible({ timeout: 30_000 });
  // What was decided stays and says how it ended until the person closes it. The page under it never changed.
  await expect(dialog).toContainText("Approved");
  await expect(asks).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(page.url()).toBe(url);
  await newcomer.context().close();
  await page.context().close();
});

test("Next opens what an agent may not do alone, and the answer holds", async ({ browser }) => {
  const page = await openBrowser(browser);
  await openComputer(page, attic);
  await expect(row(page, "delta")).toBeVisible({ timeout: 30_000 });
  const pane = join(root, "asking-pane");
  mkdirSync(join(pane, "core"), { recursive: true });
  const env = { ...attic.env, HC_SOCKET: cores[1]!.socketPath };
  const stateDirectory = env.SIGO_STATE_DIR;
  if (!stateDirectory) throw new Error("The computer has a state directory.");
  const inPane = createPaneRunner({
    hc: process.env.SIGO_TEST_HC!,
    root: pane,
    env,
    stateDirectory,
  });
  // An agent may ask for more care by itself, but not for less.
  const policy = (state: "on" | "off") =>
    expect(runSigoCapture(attic.env, ["device", "approval", state, "--yes", "--json"]).code).toBe(
      0,
    );
  policy("on");
  const asked = await inPane("agent", "", [
    compiledSigo(),
    "device",
    "approval",
    "off",
    "--yes",
    "--json",
  ]);
  expect(asked.code, asked.stderr + asked.stdout).toBe(6);

  const asks = inboxOf(page).locator('[data-slot="inbox-request"]');
  await expect(asks).toHaveCount(1, { timeout: 20_000 });
  const url = page.url();
  const dialog = page.getByRole("dialog", { name: "Approve an operation" });
  // An agent may wait too, and what waits longest comes first.
  await expect(async () => {
    await next(page);
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await dialog.getByRole("button", { name: "Decline" }).click();
  await expect(asks).toHaveCount(0, { timeout: 20_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(access(attic).policy).toBe("approve");
  policy("off");
  await page.context().close();
});

test("a browser with a key and a copy, but no trust any more, shows no agents and asks for nothing", async ({
  browser,
}) => {
  const before = new Set(access(attic).devices.map(({ id }) => id));
  const page = await openBrowser(browser);
  const mine = access(attic).devices.find(({ id }) => !before.has(id));
  await page.goto("about:blank");
  expect((await runDevicesAsync(attic.env, "revoke", mine!.id.slice(0, 12))).code).toBe(0);

  await openHome(page, "alpha");
  await expect(inboxOf(page).getByText("It no longer trusts this browser")).toBeVisible({
    timeout: 20_000,
  });
  await expect(inboxOf(page).getByText("delta")).toHaveCount(0);
  expect(access(attic).pending).toEqual([]);
  await page.context().close();
  // The revocation turned New-device approval on (SIGO-1265). The next test opens a new browser without it.
  expect((await runDevicesAsync(attic.env, "approval", "off")).code).toBe(0);
});

test("a computer that goes offline keeps its last agents and says why they do not open", async ({
  browser,
}) => {
  const page = await openBrowser(browser);
  await attic.hostDaemon.stop();
  const away = inboxOf(page).locator('[data-slot="inbox-away"]').filter({ hasText: "delta" });
  await expect(away.locator('[data-slot="inbox-away-row"]')).toContainText("delta", {
    timeout: 30_000,
  });
  await expect(away).toContainText("Offline", { timeout: 60_000 });
  await expect(away).toContainText("when it is online again");
  await expect(away.getByRole("link")).toHaveCount(0);
  await expect(row(page, "alpha")).toBeVisible();

  await openHome(page);
  await expect(away.locator('[data-slot="inbox-away-row"]')).toContainText("delta", {
    timeout: 20_000,
  });
  await expect(away).toContainText("Offline");

  await attic.restartHostDaemon();
  await expect(row(page, "delta")).toBeVisible({ timeout: 60_000 });
  await page.context().close();
});

/** The Bot Iris on the first computer, with a result that waits. */
async function seedReview(title: string) {
  const state = join(root, "studio", "state");
  const post = await localOwnerFetch(state, await studio.hostDaemon.origin);
  const created = await post(BOT_API_PATHS.create, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
  });
  const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await created.json());
  seedPresentedTask(state, { botId: bot.id, title, summary: "It works." });
}

/** Mei mentions the person on two Tasks of a Workspace. */
async function mentionTwice(titles: readonly [string, string]) {
  const db = await site.service.d1();
  const mei = await createTestAccount(db, { name: "Mei", email: "mei@example.test" });
  const created = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
  });
  const { id: workspaceId } = workspaceSchema.parse(await created.json());
  await addWorkspaceMember(db, workspaceId, mei, { invitedBy: owner });
  const client = createWorkspaceHttpClient({
    workspaceId,
    serviceOrigin: site.service.origin.origin,
    getToken: () => mei.sessionToken,
  });
  const send = (type: string, payload: Record<string, unknown>) =>
    client.mutate({ mutationId: crypto.randomUUID(), type, payload });
  for (const [index, title] of titles.entries()) {
    const id = `task-${index}`;
    await send(CREATE_TASK_MUTATION, { id, title });
    const body = `[@Ada](sigo://member/${owner.accountId}) can you look?`;
    await send(POST_TASK_COMMENT_MUTATION, { id: `ask-${index}`, taskId: id, body });
  }
}

/** Each place with something in it, light and dark: what axe finds, and the shot for `DeskNavigation`. */
async function expectBoards(page: Page) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const place of ["Bots", "Terminals", "Workspaces"] as const) {
    await openPlace(page, place);
    await expect(sidebarOf(page).getByRole("region", { name: BOARD_LISTS[place] })).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      expect(await axeViolations(page, ".workbench-navigation")).toEqual([]);
      expect(await axeViolations(page, ".workbench-sidebar")).toEqual([]);
      await recordDesignShot(page, {
        board: "DeskNavigation",
        state: { place: place.toLowerCase(), state: "normal" },
        theme,
      });
    }
  }
  if (size) await page.setViewportSize(size);
}

const BOARD_LISTS = { Bots: "Bots", Terminals: "Agents", Workspaces: "Workspaces" } as const;

test("Next that needs you goes through Bots, terminals and Workspaces, and the count follows other devices", async ({
  browser,
}) => {
  await seedReview("Fix the login page");
  tell("delta", "ask");
  const page = await openBrowser(browser);
  await expect(card(page, "delta")).toBeVisible({ timeout: 20_000 });
  await mentionTwice(["Pay suppliers", "Refund flow"]);
  const other = await openBrowser(browser);
  for (const each of [page, other]) {
    await each.evaluate(() => {
      Reflect.set(window, "__samePage", true);
      window.dispatchEvent(new Event("focus"));
    });
    // One Review, one agent and each of the two mentions of the Workspace.
    await expectWaiting(each, "Bots", 1);
    await expectWaiting(each, "Terminals", 1);
    await expectWaiting(each, "Workspaces", 2);
  }
  await expectBoards(other);

  await next(page);
  const review = page.getByRole("dialog", { name: "Iris needs you" });
  await expect(review.getByRole("region", { name: "Review: Fix the login page" })).toBeVisible();
  await review.getByRole("button", { name: "Close" }).first().click();
  await next(page);
  await expect(page).toHaveURL(/layoutTab=delta-tab/);
  await next(page);
  await expect(page.getByRole("heading", { name: "Pay suppliers", level: 1 })).toBeVisible();
  // Reading a mention settles it, on the other device too.
  await expectWaiting(page, "Workspaces", 1);
  await next(page);
  await expect(page.getByRole("heading", { name: "Refund flow" })).toBeVisible();
  await expectWaiting(page, "Workspaces", 0);
  await next(page);
  await expect(review).toBeVisible();
  await review.getByRole("button", { name: "Close" }).first().click();

  // Answered on the other device: nobody touches this page.
  await openPlace(other, "Bots");
  await expect(sidebarOf(other).locator('[data-slot="bot-row"]')).toContainText(
    "Review: Fix the login page",
  );
  await next(other);
  await other
    .getByRole("dialog", { name: "Iris needs you" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expectWaiting(page, "Bots", 0);
  await expectWaiting(page, "Terminals", 1);
  expect(await page.evaluate(() => Reflect.get(window, "__samePage"))).toBe(true);

  // Nobody can say whether the agent still asks once its computer is away.
  await attic.hostDaemon.stop();
  await expect(placeIcon(page, "Terminals")).toHaveAccessibleName("Terminals", { timeout: 60_000 });
  await openPlace(page, "Terminals");
  await expect(inboxOf(page).locator('[data-slot="inbox-away"]')).toContainText("delta");
  await page.context().close();
  await other.context().close();
});
