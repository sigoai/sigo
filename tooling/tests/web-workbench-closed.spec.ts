import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { signInAs, startAccountWebHost, startLocalService } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// The Web workbench is closed on https://sigo.sh and open on https://staging.sigo.sh (SIGO-1288). Both
// serve one build, so this opens the official release build at both addresses: the browser resolves
// them to a local host, and every other sigo.sh name to nothing. SIGO-1289 deletes this file.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

const CLOSED = "The workbench does not open in the browser yet";

let root: string;
let host: ReturnType<typeof startAccountWebHost>;
let browser: Browser;
let core: Awaited<ReturnType<typeof startCore>>;

test.beforeAll(async ({ playwright, launchOptions }) => {
  const build = fileURLToPath(new URL("../../apps/web/dist-official/index.html", import.meta.url));
  if (!existsSync(build)) throw new Error("Run `pnpm build:test` first: no official build.");
  root = mkdtempSync("/tmp/hb-web-closed-");
  host = startAccountWebHost({ build: "dist-official", https: true });
  const { port } = new URL(await host.ready);
  browser = await playwright.chromium.launch({
    ...launchOptions,
    args: [
      ...(launchOptions.args ?? []),
      `--host-resolver-rules=MAP sigo.sh:443 127.0.0.1:${port}, MAP staging.sigo.sh:443 127.0.0.1:${port}, MAP *.sigo.sh ~NOTFOUND`,
      "--ignore-certificate-errors",
    ],
  });
  core = await startCore(join(root, "core"), "closed-probe");
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
});

test.afterAll(async () => {
  await cleanUp(
    () => browser?.close(),
    () => core?.stop(),
    () => host?.dispose(),
  );
  rmSync(root, { recursive: true, force: true });
});

/** A computer of an account whose Service has its Web site at `webOrigin`, and a signed-in page there. */
async function openSite(
  webOrigin: string,
  use: (page: Page, computer: LinkedEnvironment) => Promise<void>,
) {
  const home = join(root, new URL(webOrigin).hostname);
  const { service } = await startLocalService({ webOrigin, persistRoot: join(home, "service") });
  let computer: LinkedEnvironment | undefined;
  const context = await browser.newContext({ reducedMotion: "reduce" });
  try {
    const entry = `${webOrigin}/?service=${encodeURIComponent(service.origin.origin)}`;
    const site = { service, webOrigin, entry, dispose: () => service.dispose() };
    const owner = await createTestAccount(await service.d1(), { name: "ada" });
    computer = await startLinkedEnvironment({
      browser,
      root: home,
      coreSocket: core.socketPath,
      account: { site, owner },
      newDevices: "default",
    });
    const page = await context.newPage();
    await signInAs(page, service, owner.sessionToken);
    await use(page, computer);
  } finally {
    await cleanUp(
      () => context.close(),
      () => computer?.dispose(),
      () => service.dispose(),
    );
  }
}

/** What the page asks of the channel Worker: `attach` for each computer, `terminal-records` for terminals. */
async function recordChannelCalls(page: Page) {
  const calls: string[] = [];
  await page.exposeFunction("recordChannelCall", (kind: string) => calls.push(kind));
  await page.addInitScript(() => {
    const { postMessage } = MessagePort.prototype;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: [unknown]) {
      const [message] = args;
      if (typeof message === "object" && message && "kind" in message)
        void Reflect.get(window, "recordChannelCall")(String(message.kind));
      Reflect.apply(postMessage, this, args);
    };
  });
  return calls;
}

function recordTerminalEngine(page: Page) {
  const requests: string[] = [];
  page.context().on("request", (request) => {
    const url = request.url();
    if (/\.wasm|terminal[.-]worker|ghostty/i.test(url)) requests.push(url);
  });
  return requests;
}

function devices(computer: LinkedEnvironment) {
  const listed = runSigoCapture(computer.env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return z
    .object({
      devices: z.array(z.object({ id: z.string() })),
      pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
    })
    .parse(JSON.parse(listed.stdout));
}

/** Approves the browser that is waiting, as the owner does on the computer. */
async function approve(page: Page, computer: LinkedEnvironment) {
  const code = page.getByLabel("Verification code");
  await expect(code).toBeVisible({ timeout: 20_000 });
  const text = (await code.textContent())?.trim();
  const request = devices(computer).pending.find((item) => item.code === text);
  if (!request) throw new Error("The waiting browser has no request on the computer.");
  const approved = await runDevicesAsync(computer.env, "approve", request.deviceId.slice(0, 12));
  expect(approved.code, approved.output).toBe(0);
}

/** The links that the CLI writes for the browser. */
async function links({ site, owner, env: home }: LinkedEnvironment) {
  const issued = await site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "CLI links", expiresInDays: 30 }),
  });
  const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
  const env = { ...home, SIGO_TOKEN: token, SIGO_TEST_OPENED: join(root, "opened") };
  const link = (...args: string[]) => {
    const result = runSigoCapture(env, [...args, "--web", "--json"]);
    expect(result.code, result.output).toBe(0);
    return z.object({ url: z.url() }).parse(JSON.parse(result.stdout)).url;
  };
  return {
    computer: link("computer", "view"),
    space: link("space", "open", "alpha"),
    terminal: link("terminal", "view", "t7"),
  };
}

/** Opens an address and gives the page the time in which it would connect to a trusted computer. */
async function visit(page: Page, address: string) {
  const computers = page.waitForResponse((response) =>
    response.url().endsWith("/v1/account/environments"),
  );
  await page.goto(address);
  await computers;
  await page.waitForTimeout(2_000);
}

const spaces = (page: Page) => sidebarOf(page).locator('[data-slot="sidebar-spaces"]');
const closedPage = (page: Page) => page.getByRole("heading", { name: CLOSED });

test("https://sigo.sh keeps the workbench closed and opens no terminal", async () => {
  await openSite("https://sigo.sh", async (page, computer) => {
    const engine = recordTerminalEngine(page);
    const calls = await recordChannelCalls(page);
    const at = await links(computer);

    // The addresses of the closed part do not even ask the computer for approval.
    for (const address of [at.terminal, at.space]) {
      await visit(page, address);
      await expect(closedPage(page)).toBeVisible({ timeout: 20_000 });
      expect(new URL(page.url()).origin).toBe("https://sigo.sh");
      await expect(page.getByRole("link", { name: "Open in Sigo Desktop" })).toHaveAttribute(
        "href",
        /^sigo:\/\/workbench\/computers\//,
      );
    }
    const release = await page.evaluate(async () => (await fetch("/version.json")).json());
    expect(release).toMatchObject({ mode: "official-service" });
    expect(calls).toEqual([]);
    expect(devices(computer)).toEqual({ devices: [], pending: [] });

    // The computer itself still approves this browser, for its Bots and settings.
    await page.goto(at.computer);
    await approve(page, computer);
    await expect(closedPage(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-slot="computer-surface"]')).toHaveAttribute(
      "data-connected",
      "true",
      { timeout: 20_000 },
    );
    await expect(page.getByRole("list", { name: "Terminals" })).toHaveCount(0);
    expect(calls).toContain("attach");

    // A trusted browser gets no further: not by itself, not from the shell, not by address.
    calls.length = 0;
    await visit(page, computer.site.entry);
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    await expect(sidebarOf(page).locator('[data-slot="sidebar-inbox"]')).toBeVisible();
    await expect(spaces(page)).toHaveCount(0);
    for (const address of [at.terminal, at.space]) {
      await visit(page, address);
      await expect(closedPage(page)).toBeVisible({ timeout: 20_000 });
    }
    expect(calls).toEqual([]);
    expect(engine).toEqual([]);
  });
});

test("https://staging.sigo.sh opens the workbench from the same build", async () => {
  await openSite("https://staging.sigo.sh", async (page, computer) => {
    const engine = recordTerminalEngine(page);
    const calls = await recordChannelCalls(page);
    await page.goto((await links(computer)).terminal);
    await approve(page, computer);
    await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
      timeout: 30_000,
    });
    expect(new URL(page.url()).origin).toBe("https://staging.sigo.sh");
    await expect(spaces(page)).toBeVisible();
    await expect(closedPage(page)).toHaveCount(0);
    expect(calls).toContain("terminal-records");
    expect(engine.length).toBeGreaterThan(0);
  });
});
