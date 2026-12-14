import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { captureScreen, cleanUp, layoutRpc, startCore, type FixtureAgent } from "./core-fixture.ts";
import { runHostDaemon, runSigo } from "./host-daemon-fixture.ts";
import { localTakes } from "./local-environment.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";
import { space } from "./workbench-route-fixture.ts";

// SIGO-160: `sigo start` serves the local workbench on 127.0.0.1 (ADR-0014). Opening its printed URL with
// a one-time token lets the browser view this computer's Terminals, Spaces, and Inbox as the local owner without
// an Account, and Take control on first input. Assert external outcomes: accessible names, browser cookies,
// and probe keys/grid; do not inspect Host daemon internals.

test.setTimeout(120_000);

const hc = process.env.SIGO_TEST_HC;
const PROBE = "local-probe";
/** Agent state reported by fixture t7: appears in Inbox. The real core probe does not report agent state. */
const AGENT: FixtureAgent = { state: "done", createdMs: 1_000, statusMs: 2_000, turn: 1 };

/** A `sigo start` instance with an isolated state dir connected to the given core. */
function hostDaemonEnv(root: string, name: string, socket: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, name),
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
}

/** Local workbench URL printed by `sigo start` (with one-time token). */
async function printedUrl(hostDaemon: ReturnType<typeof runHostDaemon>) {
  const origin = await hostDaemon.origin;
  let url: URL | undefined;
  await expect
    .poll(() => {
      const match = new RegExp(`^(${origin}/\\?token=\\S+)$`, "m").exec(hostDaemon.output());
      url = match?.[1] ? new URL(match[1]) : undefined;
      return url;
    })
    .toBeDefined();
  return url!;
}

/** Local workbench is authenticated: sidebar shows Inbox and Spaces, and this computer is online. */
async function expectWorkbench(page: Page) {
  const sidebar = page.getByRole("navigation", { name: "Inbox and Spaces" });
  await expect(sidebar).toBeVisible({ timeout: 20_000 });
  await expect(sidebar.getByRole("button", { name: "Inbox" })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Spaces" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible();
  await expect(
    sidebar.locator('[data-slot="computer-spaces"] [data-slot="status-dot"][title="Online"]'),
  ).toBeVisible();
  await expect(page.getByRole("contentinfo", { name: "Status bar" })).toHaveCount(0);
}

/** Page reads the Terminal directory via same-origin `/api` as the local owner (cookie sent by browser) and finds probe t7's path. */
async function probePath(page: Page) {
  const directory = (await page.evaluate(async () => {
    const response = await fetch("/api/terminals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    return response.json();
  })) as {
    environmentId: string;
    cores: { coreId: string; terminals: { address: string; name: string }[] }[];
  };
  const core = directory.cores.find(({ terminals }) =>
    terminals.some(({ address, name }) => address === "t7" && name === PROBE),
  );
  expect(core).toBeDefined();
  return `/computers/${directory.environmentId}/terminals/${core!.coreId}/t7`;
}

test("sigo start 打印本机地址：不登录看到终端、Spaces、Inbox，首次输入即接管，token 清出地址栏，刷新仍已认证", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/hb-local-");
  const core = await startCore(join(root, "core"), PROBE, undefined, hc ? {} : { agent: AGENT });
  let hostDaemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    // The Done group only displays root agents that have a Pane in the shared layout.
    if (!hc) {
      const seeded = await layoutRpc(core.socketPath, "doc.set", {
        version: 0,
        value: {
          spaces: [
            { id: "initial-space", name: "工作台", tabs: [] },
            space("agent-space", "探针", "t7"),
          ],
        },
      });
      expect(seeded.result).toEqual({ version: 1 });
    }
    hostDaemon = runHostDaemon(hostDaemonEnv(root, "state", core.socketPath));
    const url = await printedUrl(hostDaemon);
    const screen = await captureScreen(page);
    // Local page does not use device proof: no challenge, no grant.
    const deviceRequests: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (["/api/approval", "/api/grant", "/api/ticket"].includes(pathname))
        deviceRequests.push(pathname);
    });

    await page.goto(url.href);
    await expectWorkbench(page);
    // Token has been stripped from the address bar; URL points to this computer's local workbench.
    expect(new URL(page.url()).searchParams.has("token")).toBe(false);
    expect(new URL(page.url()).pathname).toMatch(/^\/computers\/[A-Za-z0-9_-]+$/);
    // Local-owner cookie: HttpOnly, SameSite=Strict, Path=/, with instance ID in the name.
    const cookies = await page.context().cookies(url.origin);
    expect(cookies).toEqual([
      expect.objectContaining({
        name: expect.stringMatching(/^sigo_local_[0-9a-f]{24}$/),
        httpOnly: true,
        sameSite: "Strict",
        path: "/",
        secure: false,
      }),
    ]);
    // Inbox shows the probe (fixture reports agent state "Done").
    if (!hc)
      await expect(
        page
          .getByRole("navigation", { name: "Inbox and Spaces" })
          .getByRole("button", { name: /Done 1/ }),
      ).toBeVisible();

    // Open Terminal: start Observing (probe receives zero bytes); first input takes control and resizes PTY to this page's dimensions.
    await seedTerminalKeyboardCalibration(page, url.origin);
    const bookmark = new URL(await probePath(page), url.origin).href;
    await page.goto(bookmark);
    await expect.poll(screen).toContain("KEYS[]");
    expect((await core.probe()).keys).toBe("");
    if (hc) {
      await expect(
        page.getByRole("dialog", { name: `${PROBE} peek` }).locator("textarea"),
      ).toBeFocused();
    } else {
      await page.getByRole("region", { name: "Terminal screen" }).press("Enter");
    }
    await page.keyboard.type("A");
    await expect.poll(async () => (await core.probe()).keys).toBe("41");
    await expect.poll(screen).toContain("KEYS[41]");
    // Take control sent over data channel (ADR-0028): test hook records the take-control call from this page.
    const takes = await localTakes(page);
    expect(takes).toHaveLength(1);
    const [grid] = takes;
    await expect.poll(async () => (await core.probe()).grid).toEqual([grid?.cols, grid?.rows]);
    expect(deviceRequests).toEqual([]);

    // Reload keeps the local credential. Revisiting the bookmark opens the same process.
    await page.reload();
    if (hc) {
      await expect(page.getByRole("dialog", { name: `${PROBE} peek` })).toHaveCount(0);
      await page.goto(bookmark);
    }
    await expect.poll(screen).toContain("KEYS[41]");
    await expect(page.getByRole("heading", { name: "Reopen local workbench" })).toHaveCount(0);
  } finally {
    await cleanUp(
      () => hostDaemon?.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Host daemon restart preserves the persisted owner cookie while rotating local-owner.key invalidates it and sigo open issues a fresh URL", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/hb-local-");
  const core = await startCore(join(root, "core"), PROBE, undefined, hc ? {} : { agent: AGENT });
  const env = hostDaemonEnv(root, "state", core.socketPath);
  let hostDaemon = runHostDaemon(env);
  try {
    const first = await printedUrl(hostDaemon);
    await page.goto(first.href);
    await expectWorkbench(page);
    const workbench = page.url();

    // Second open with the same token: redemption fails and the page prompts to reopen.
    const reuse = await page.context().browser()!.newContext();
    try {
      const again = await reuse.newPage();
      await again.goto(first.href);
      await expect(again.getByRole("heading", { name: "Reopen local workbench" })).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await reuse.close();
    }

    // After stopping Host daemon, `sigo open` reports it is not running.
    await hostDaemon.stop();
    const stopped = runSigo(env, "open", "--print");
    expect(stopped.code).toBe(5);
    expect(stopped.output).toContain("Computer service is not running");

    // Ordinary restart with the same state directory keeps the persisted local-owner.key valid (ADR-0068, SIGO-770).
    hostDaemon = runHostDaemon(env);
    const restarted = await printedUrl(hostDaemon);
    await page.goto(new URL(new URL(workbench).pathname, restarted.origin).href);
    await expectWorkbench(page);

    // Rotating local-owner.key invalidates existing cookies on restart and requires a fresh `sigo open` URL.
    await hostDaemon.stop();
    rmSync(join(env.SIGO_STATE_DIR!, "local-owner.key"), { force: true });
    hostDaemon = runHostDaemon(env);
    const rotated = await printedUrl(hostDaemon);
    await page.goto(new URL(new URL(workbench).pathname, rotated.origin).href);
    await expect(page.getByRole("heading", { name: "Reopen local workbench" })).toBeVisible({
      timeout: 20_000,
    });

    // `sigo open` signs a fresh token: opening it restores access.
    const opened = runSigo(env, "open", "--print");
    expect(opened.code).toBe(0);
    const href = /^(http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)$/m.exec(opened.output)?.[1];
    expect(href).toBeDefined();
    expect(new URL(href!).origin).toBe(rotated.origin);
    await page.goto(href!);
    await expectWorkbench(page);
    expect(new URL(page.url()).searchParams.has("token")).toBe(false);
  } finally {
    await cleanUp(
      () => hostDaemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("同一浏览器里两个本机实例（同主机名、不同端口）：登录态互不覆盖，各自刷新后仍已认证", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/hb-local-");
  const core = await startCore(join(root, "core"), PROBE, undefined, hc ? {} : { agent: AGENT });
  const a = runHostDaemon(hostDaemonEnv(root, "state-a", core.socketPath));
  const b = runHostDaemon(hostDaemonEnv(root, "state-b", core.socketPath));
  try {
    const [urlA, urlB] = await Promise.all([printedUrl(a), printedUrl(b)]);
    expect(urlA.origin).not.toBe(urlB.origin);
    const other = await page.context().newPage();
    await page.goto(urlA.href);
    await expectWorkbench(page);
    await other.goto(urlB.href);
    await expectWorkbench(other);

    // Both cookies coexist (cookies are not isolated by port, so distinct names prevent overwriting each other).
    const names = (await page.context().cookies("http://127.0.0.1")).map(({ name }) => name);
    expect(names.filter((name) => name.startsWith("sigo_local_"))).toHaveLength(2);

    for (const tab of [page, other]) {
      await tab.reload();
      await expectWorkbench(tab);
      await expect(tab.getByRole("heading", { name: "Reopen local workbench" })).toHaveCount(0);
    }
  } finally {
    await cleanUp(
      () => a.stop(),
      () => b.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
