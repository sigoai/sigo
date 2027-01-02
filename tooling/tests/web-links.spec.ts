import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { focusedPane, openTerminal, screen } from "./web-terminal-page.ts";

// Links to a computer, a Space and a terminal (ADR-0098, SIGO-1283), as the CLI opens them and as a
// person pastes them. The Service has its own origin, as a self-hosted one does, and the browser
// reaches the computer through the local Relay. The computer asks before a new browser connects.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

const github = fakeGitHub();
let root: string;
let opened: string;
let site: AccountSite;
let owner: TestAccount;
let core: Awaited<ReturnType<typeof startCore>>;
let computer: LinkedEnvironment;
let env: NodeJS.ProcessEnv;
/** Two terminals in one tab of the Space `beta`, and one that no Space shows. */
let left: string;
let right: string;
let loose: string;

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-links-");
  opened = join(root, "opened");
  core = await startCore(join(root, "core"), "link-probe");
  const { runChild } = core;
  if (!runChild) throw new Error("The real core starts terminals.");
  const start = (name: string) =>
    runChild(null, name, ["sh", "-c", `echo THIS-IS-${name}; exec sleep 3600`]);
  [left, right, loose] = [start("left"), start("right"), start("loose")];
  const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
  const pane = (id: string, terminal: string) => ({
    id,
    type: "block",
    title: id === "p-right" ? "Right terminal" : undefined,
    content: { terminal },
  });
  const split = {
    id: "row",
    type: "row",
    children: [pane("p-left", left), pane("p-right", right)],
  };
  const spaces = [
    {
      id: "alpha",
      name: "alpha",
      tabs: [{ id: "alpha-tab", name: "Shell", root: pane("alpha-pane", "t7") }],
    },
    { id: "beta", name: "beta", tabs: [{ id: "beta-tab", name: "Both", root: split }] },
  ];
  await layoutRpc(core.socketPath, "doc.set", { version, value: { spaces } });
  site = await startAccountSite({ persistRoot: join(root, "service"), github, email: "recording" });
  owner = await createTestAccount(await site.service.d1(), {
    name: "ada",
    email: DEFAULT_GITHUB_USER.email,
    github: DEFAULT_GITHUB_USER,
  });
  computer = await startLinkedEnvironment({
    browser,
    root: join(root, "home"),
    coreSocket: core.socketPath,
    account: { site, owner },
    newDevices: "default",
  });
  const issued = await site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "CLI links", expiresInDays: 30 }),
  });
  const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
  env = {
    ...computer.env,
    SIGO_TOKEN: token,
    SIGO_TEST_OPENED: opened,
    SIGO_TEST_DESKTOP: "missing",
  };
});

test.afterAll(async () => {
  await cleanUp(
    () => computer?.dispose(),
    () => site?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

/** Runs an open command and returns the link that reached the browser launcher. */
function openedLink(...args: string[]): string {
  rmSync(opened, { force: true });
  const result = runSigoCapture(env, [...args, "--json"]);
  expect(result.code, result.output).toBe(0);
  const { url } = z
    .object({ type: z.literal("web_open"), url: z.url() })
    .parse(JSON.parse(result.stdout));
  const launches = readFileSync(opened, "utf8").trim().split("\n");
  expect(launches.at(-1)).toBe(url);
  // Only a command without --web asks for Desktop first, and only on macOS.
  const asksDesktop = !args.includes("--web") && process.platform === "darwin";
  expect(launches.some((launch) => launch.includes("sigo://"))).toBe(asksDesktop);
  const link = new URL(url);
  expect(link.origin).toBe(site.webOrigin);
  expect(link.searchParams.get("service")).toBe(site.service.origin.origin);
  expect(url).not.toContain(env.SIGO_TOKEN);
  return url;
}

const place = (path = "", search = "") =>
  `${site.webOrigin}/computers/${computer.target.environmentId}${path}?${search}service=${encodeURIComponent(site.service.origin.origin)}`;

/** Approves the browser that is waiting, as the owner does on the computer. */
async function approve(page: Page) {
  const code = page.getByLabel("Verification code");
  await expect(code).toBeVisible({ timeout: 20_000 });
  const text = (await code.textContent())?.trim();
  const listed = runSigoCapture(computer.env, ["device", "list", "--json"]);
  const { pending } = z
    .object({ pending: z.array(z.object({ deviceId: z.string(), code: z.string() })) })
    .parse(JSON.parse(listed.stdout));
  const request = pending.find((item) => item.code === text);
  if (!request) throw new Error("The waiting browser has no request on the computer.");
  const approved = await runDevicesAsync(computer.env, "approve", request.deviceId.slice(0, 12));
  expect(approved.code, approved.output).toBe(0);
}

const observing = (page: Page) =>
  expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
    timeout: 20_000,
  });

test("a terminal link from the CLI survives signing in, approval and a refresh", async ({
  page,
}) => {
  const link = openedLink("terminal", "view", "t7", "--open");
  await routeGitHub(page, github);
  await page.goto(link);
  await expect(page).toHaveURL(/\/login\?/);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await approve(page);
  await observing(page);
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/alpha\?.*tab=alpha-tab/);

  await page.reload();
  await observing(page);
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/alpha\?.*tab=alpha-tab/);

  // The same browser follows the other links without another request.
  const alpha = new URL(openedLink("space", "open", "alpha", "--web"));
  expect(alpha.pathname).toMatch(/^\/computers\/[^/]+\/spaces\/[^/]+\/alpha$/);
  const service = alpha.searchParams.get("service")!;
  alpha.search = new URLSearchParams({ tab: "alpha-tab", service }).toString();
  await page.goto(alpha.href);
  await expect(page.getByRole("heading", { name: "alpha" })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle(/alpha/);
  await expect(page).toHaveURL(alpha.href);
  await page.reload();
  await expect(page).toHaveURL(alpha.href);
  await expect(page.getByRole("heading", { name: "alpha" })).toBeVisible({ timeout: 20_000 });
  for (const args of [["open"], ["computer", "view", "--web"]]) {
    const whole = openedLink(...args);
    expect(new URL(whole).pathname).toBe(`/computers/${computer.target.environmentId}`);
    await page.goto(whole);
    await expect(page.locator('[data-slot="computer-surface"]')).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 20_000 },
    );
  }
});

test("a link to a terminal that is gone offers the open ones and loads no terminal engine", async ({
  page,
}) => {
  const wasm: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(".wasm")) wasm.push(request.url());
  });
  await signInAs(page, site.service, owner.sessionToken);
  const [, coreId] = /\/terminals\/([^/]+)\//.exec(openedLink("terminal", "view", "t7", "--web"))!;
  await page.goto(place(`/terminals/${coreId}/t404`));
  await approve(page);
  await expect(page.getByRole("heading", { name: "This terminal is no longer open" })).toBeVisible({
    timeout: 20_000,
  });
  expect(wasm).toEqual([]);
  await page.getByRole("link", { name: "Show open terminals" }).click();
  await expect(page.getByRole("list", { name: "Terminals" }).getByRole("link")).toHaveCount(4);
});

test("a link to a terminal of a split opens its tab on that terminal, and a refresh keeps it", async ({
  page,
}) => {
  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(site.entry);
  await page.goto(openedLink("terminal", "view", right, "--web"));
  await approve(page);
  const tab = page.getByRole("tab", { selected: true });
  await expect(tab).toHaveAttribute("id", "layout-tab-beta-tab", { timeout: 20_000 });
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/beta\?.*tab=beta-tab/);
  await expect
    .poll(() => screen(focusedPane(page)), { timeout: 20_000 })
    .toContain("THIS-IS-right");
  await expect(page).toHaveTitle(/Right terminal.*beta/);
  await page.reload();
  await expect
    .poll(() => screen(focusedPane(page)), { timeout: 20_000 })
    .toContain("THIS-IS-right");
  await expect(page).toHaveTitle(/Right terminal.*beta/);

  // The terminal that the person chooses here is the one that a refresh and the back button show.
  const title = page.locator('[data-pane-id="p-left"] h1');
  await title.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(focusedPane(page)).toHaveAttribute("data-pane-id", "p-left");
  await expect(page).not.toHaveTitle(/Right terminal/);
  await title.click();
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => screen(focusedPane(page))).toContain("THIS-IS-left");
  await page.reload();
  await expect.poll(() => screen(focusedPane(page)), { timeout: 20_000 }).toContain("THIS-IS-left");
  await sidebarOf(page).getByRole("link", { name: "Tasks" }).click();
  await expect(page).toHaveURL(/\/workspaces(?:\?|$)|\/tasks(?:\?|$)/);
  await page.goBack();
  await expect.poll(() => screen(focusedPane(page)), { timeout: 20_000 }).toContain("THIS-IS-left");

  // The address of the terminal is not left behind as a step of its own: back leads to the list.
  await page.goto(place());
  await openTerminal(page, right);
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/beta\?.*tab=beta-tab/);
  await expect
    .poll(() => screen(focusedPane(page)), { timeout: 20_000 })
    .toContain("THIS-IS-right");
  await page.goBack();
  await expect(page.getByRole("list", { name: "Terminals" })).toBeVisible();

  // A terminal that no Space shows opens over the panes of a Space, and a refresh keeps it.
  await page.goto(openedLink("terminal", "view", loose, "--web"));
  const peek = page.locator('[data-slot="terminal-peek"]');
  await expect.poll(() => screen(peek), { timeout: 20_000 }).toContain("THIS-IS-loose");
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/[^/]+\?/);
  await page.reload();
  await expect.poll(() => screen(peek), { timeout: 20_000 }).toContain("THIS-IS-loose");
});

test("a computer of another account names the account, and switching it keeps the link", async ({
  page,
}) => {
  const other = await createTestAccount(await site.service.d1(), {
    name: "grace",
    email: "grace@example.test",
  });
  await routeGitHub(page, github);
  await page.goto(site.entry);
  // Stored once, so that signing out below is not undone by the next page.
  await page.evaluate(([key, token]) => localStorage.setItem(key, token), [
    `sigo-account:${site.service.origin.origin}`,
    other.sessionToken,
  ] as const);
  const link = place("/spaces/main/alpha");
  await page.goto(link);
  await expect(
    page.getByRole("heading", { name: "This computer is not in your account" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("You are signed in as grace@example.test.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Devices" })).toBeVisible();

  await page.getByRole("button", { name: "Switch account" }).click();
  await page.getByRole("button", { name: "Continue with GitHub" }).click({ timeout: 20_000 });
  await expect(page.getByLabel("Verification code")).toBeVisible({ timeout: 20_000 });
  const back = new URL(page.url());
  expect(back.pathname).toBe(new URL(link).pathname);
  expect(back.pathname).toContain("/spaces/main/alpha");
});

test("a computer that is linked again opens without a reload", async ({ page }) => {
  await signInAs(page, site.service, owner.sessionToken);
  // The account does not list the computer until it is linked again.
  const list = "**/v1/account/environments";
  await page.route(list, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), environments: [] } });
  });
  await page.goto(place());
  const refused = page.getByRole("heading", { name: "This computer is not in your account" });
  await expect(refused).toBeVisible({ timeout: 20_000 });
  await page.unroute(list);
  await expect(page.getByLabel("Verification code")).toBeVisible({ timeout: 30_000 });
  await expect(refused).toBeHidden();
});

test("a broken link says so, and a foreign return address is not followed", async ({ page }) => {
  await signInAs(page, site.service, owner.sessionToken);
  const service = `service=${encodeURIComponent(site.service.origin.origin)}`;
  await page.goto(`${site.webOrigin}/computers/0a9b8c7d-6e5f?${service}`);
  await expect(page.getByRole("heading", { name: "This link does not work" })).toBeVisible();
  await page.getByRole("link", { name: "Open Devices" }).click();
  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "home" }),
  ).toBeVisible();

  for (const target of ["//evil.example/x", "https://evil.example/x", "/\\evil.example/x"]) {
    await page.goto(`${site.webOrigin}/login?${service}&redirect=${encodeURIComponent(target)}`);
    await expect(page.getByRole("heading", { name: "Choose a computer to open" })).toBeVisible();
    expect(new URL(page.url()).origin).toBe(site.webOrigin);
  }
});
