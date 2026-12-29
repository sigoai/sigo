import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// Opens the build that release.yml deploys, at the address of production: the browser resolves
// https://sigo.sh to a local host, and every other sigo.sh name to nothing.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let host: ReturnType<typeof startAccountWebHost>;
let browser: Browser;
let core: Awaited<ReturnType<typeof startCore>>;

test.beforeAll(async ({ playwright, launchOptions }) => {
  const build = fileURLToPath(new URL("../../apps/web/dist-official/index.html", import.meta.url));
  if (!existsSync(build)) throw new Error("Run `pnpm build:test` first: no official build.");
  root = mkdtempSync("/tmp/hb-web-official-");
  host = startAccountWebHost({ build: "dist-official", https: true });
  const { port } = new URL(await host.ready);
  browser = await playwright.chromium.launch({
    ...launchOptions,
    args: [
      ...(launchOptions.args ?? []),
      `--host-resolver-rules=MAP sigo.sh:443 127.0.0.1:${port}, MAP *.sigo.sh ~NOTFOUND`,
      "--ignore-certificate-errors",
    ],
  });
  core = await startCore(join(root, "core"), "official-probe");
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

/** The link to the terminal that the CLI writes for the browser. */
async function terminalLink({ site, owner, env: home }: LinkedEnvironment) {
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
  return link("terminal", "view", "t7");
}

const spaces = (page: Page) => sidebarOf(page).locator('[data-slot="sidebar-spaces"]');

test("https://sigo.sh opens a terminal of an approved computer", async () => {
  await openSite("https://sigo.sh", async (page, computer) => {
    const engine = recordTerminalEngine(page);
    const calls = await recordChannelCalls(page);
    await page.goto(await terminalLink(computer));
    await approve(page, computer);
    await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
      timeout: 30_000,
    });
    expect(new URL(page.url()).origin).toBe("https://sigo.sh");
    await expect(spaces(page)).toBeVisible();
    const release = await page.evaluate(async () => (await fetch("/version.json")).json());
    expect(release).toMatchObject({ mode: "official-service" });
    expect(calls).toContain("terminal-records");
    expect(engine.length).toBeGreaterThan(0);
  });
});
