import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  CMD_DOWN,
  CMD_UP,
  expectModalAxe,
  isolatedCore,
  nativeKeys,
  openPalette,
  P_DOWN,
  P_REPEAT,
  paletteOf,
  space,
  writeSpaces,
} from "./command-palette-fixture.ts";
import { layoutRpc } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F3 (SIGO-106): workbench toolbar and Desktop Shift+Cmd+P open the command palette; searches plain live terminals,
// agent-reported terminals, and Spaces; actions (new terminal, new Space, settings, add phone) work. On Web, Cmd+T stays with the browser so new terminals use the command palette.
// Expected values come from independent sources: terminal names/addresses are passed to hc at launch, and Spaces are written directly to core's herdr-app layout doc.
// Browser runs against Local workbench (Local owner identity, ADR-0014); Desktop tests only native shell capabilities: Shift+Cmd+P dispatched via Electron WebContents while terminal is focused,
// plus Desktop-only Cmd+T hint. Local page shares "Add phone" with Desktop (available whenever local environment is connected, SIGO-166).

const hc = process.env.SIGO_TEST_HC;

test("本机页面键盘访问快捷键设置和命令面板", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-keyboard-settings-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    start();
    started = true;
    await writeSpaces(socket, []);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    const url = new URL(local.href);
    url.searchParams.set("settings", "keyboard");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript({
      path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    });
    await page.goto(url.href);
    const settings = page.getByRole("dialog", { name: "Settings" });
    const heading = settings.getByRole("heading", { name: "Shortcuts", exact: true });
    await expect
      .poll(async () => ({
        route: new URL(page.url()).searchParams.get("settings"),
        heading: await heading.isVisible(),
      }))
      .toEqual({ route: "keyboard", heading: true });
    const search = settings.getByRole("searchbox", { name: "Search actions, keys or scope" });
    await search.fill(
      process.platform === "darwin" ? "⌘D Terminal input" : "Ctrl+Shift+O Terminal input",
    );
    await expect(settings.getByRole("list", { name: "App actions" })).toContainText("Split right");
    await search.fill("Keyboard shortcuts");
    const row = settings.getByRole("listitem").filter({ hasText: "Keyboard shortcuts" });
    await expect(row).toContainText("Unbound");
    await expect(row).not.toContainText("Unavailable");
    await search.press("Enter");
    await expect(settings).toBeVisible();
    await search.press("Escape");
    await expect(settings).toBeHidden();
    expect(new URL(page.url()).searchParams.has("settings")).toBe(false);

    const trigger = page.getByRole("toolbar", { name: "Workbench commands" }).getByRole("button");
    await expect(trigger).toBeFocused();
    const printing = await trigger.evaluate((element) =>
      [false, true].flatMap((metaKey) =>
        [false, true].map((shiftKey) =>
          element.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: shiftKey ? "P" : "p",
              code: "KeyP",
              metaKey,
              ctrlKey: !metaKey,
              shiftKey,
              bubbles: true,
              cancelable: true,
            }),
          ),
        ),
      ),
    );
    expect(printing).toEqual([true, true, true, true]);
    await expect(paletteOf(page)).toBeHidden();

    await trigger.press("Enter");
    const palette = paletteOf(page);
    const query = palette.getByRole("combobox");
    await expect(query).toBeFocused();
    await expect(palette.getByRole("button", { name: "Keyboard shortcuts" })).toBeVisible();
    await query.fill("New terminal");
    const unavailable = palette.getByRole("option", { name: /^New terminal/ });
    await expect(unavailable).toHaveAttribute("aria-disabled", "true");
    await expect(unavailable).toContainText("No active Space");
    await query.fill("Keyboard shortcuts");
    await query.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await expect(palette).toBeVisible();
    await query.press("Enter");
    await expect(heading).toBeVisible();
    expect(new URL(page.url()).searchParams.get("settings")).toBe("keyboard");
    await expect(settings.getByRole("button", { name: "Open command palette" })).toHaveCount(0);

    const evidence = process.env.SIGO_EVIDENCE_DIR;
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveClass(
        colorScheme === "dark" ? /dark/ : /^(?!.*dark)/,
      );
      await expectModalAxe(page, '[role="dialog"][data-state="open"]');
      if (evidence)
        await page.screenshot({ path: join(evidence, `keyboard-settings-${colorScheme}.png`) });
      await settings.getByRole("button", { name: "Close settings" }).press("Enter");
      await expect(settings).toBeHidden();
      await expect(trigger).toBeFocused();
      await trigger.press("Enter");
      await expect(query).toBeFocused();
      await expectModalAxe(page, "[data-command-palette]");
      if (evidence)
        await page.screenshot({ path: join(evidence, `keyboard-palette-${colorScheme}.png`) });
      await query.fill("Keyboard shortcuts");
      await expect(palette.getByRole("option", { name: /^Keyboard shortcuts/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await query.press("Enter");
      await expect(heading).toBeVisible();
    }
    await settings.getByRole("button", { name: "Close settings" }).press("Enter");
    await expect(trigger).toBeFocused();

    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const collapsedTrigger = page.getByRole("button", { name: "Open command palette" });
    await collapsedTrigger.press("Enter");
    await expect(query).toBeFocused();
    await query.press("Escape");
    await expect(collapsedTrigger).toBeFocused();

    // The local page reads its directory from the shared environment stream (SIGO-262), not `/api/terminals`.
    await page.route("**/api/environment/stream", (route) =>
      route.fulfill({ status: 403, json: { error: "local_unauthorized" } }),
    );
    await page.goto(url.href);
    await expect(page.getByText("Reopen local workbench")).toBeAttached();
    await expect(heading).toBeVisible();
    await expect(settings.getByRole("button", { name: "Open command palette" })).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("settings")).toBe("keyboard");
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

// SIGO-231: when the other peer removes a tab during exit animation, delayed actions must not target the replacement tab.
test("desktop: Tab on the current Space goes inside with Select tab shortcuts on its tabs, and Esc steps back (SIGO-743) @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "requires a graphical session that can run Electron and an isolated hc",
  );
  test.setTimeout(120_000);
  const apple = process.platform === "darwin";
  const root = mkdtempSync("/tmp/sigo-palette-desk-inside-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { start, stop } = isolatedCore(root, socket);
  let started = false;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const { agent, shell } = start();
    started = true;
    const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    await writeSpaces(socket, [
      {
        id: "sp-sigo",
        name: "sigo",
        folder: "",
        tabs: [
          {
            id: "tb-main",
            name: "main",
            root: { id: "r-main", type: "row", children: [block("p-agent", agent)] },
          },
          {
            id: "tb-web",
            name: "web",
            root: { id: "r-web", type: "row", children: [block("p-shell", shell)] },
          },
        ],
      },
    ]);
    app = await launchDesktop(root);
    const page = await app.firstWindow({ timeout: 10_000 });
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await sidebar.getByRole("button", { name: "sigo" }).click({ timeout: 20_000 });
    await expect(sidebar.locator('[data-slot="space-row"][aria-pressed="true"]')).toContainText(
      "sigo",
    );
    await expect(page.getByRole("region", { name: "Terminal screen" }).first()).toBeVisible({
      timeout: 20_000,
    });

    await nativeKey(app, "K", apple ? ["meta"] : ["control", "shift"]);
    const palette = paletteOf(page);
    const search = palette.getByRole("combobox");
    await expect(search).toBeFocused();
    await search.fill("sigo");
    await expect(palette.getByRole("option").first()).toHaveAttribute("data-kind", "space");
    await nativeKey(app, "Tab");
    const leave = palette.getByRole("button", { name: "Leave sigo" });
    await expect(leave).toBeVisible();
    await expect(palette.locator("[cmdk-group-heading]")).toHaveText([
      "Tab 1 · main",
      "Tab 2 · web",
    ]);
    // Inside the current Space each tab's first row shows its effective Select tab shortcut.
    await expect(palette.locator('[data-slot="command-shortcut"]')).toHaveText(
      apple
        ? ["⌘1", "⌘2"]
        : process.platform === "win32"
          ? ["Ctrl+Shift+1", "Ctrl+Shift+2"]
          : ["Alt+1", "Alt+2"],
    );
    await expect(palette.locator('[data-slot="palette-footer"]')).toContainText("esc Back");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(leave).toBeVisible();
      await page.screenshot({
        path: join(
          process.env.SIGO_EVIDENCE_DIR ?? root,
          `desktop-palette-inside-${colorScheme}.png`,
        ),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await nativeKey(app, "Escape");
    await expect(leave).toHaveCount(0);
    await expect(palette).toBeVisible();
    await nativeKey(app, "Escape");
    await expect(palette).toBeHidden();
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("真实 core：新建 Space 的同源回复丢失后显示错误且不自动重发", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-space-lost-reply-");
  const socket = join(root, "hc.sock");
  const { core, start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  const output = process.env.SIGO_EVIDENCE_DIR ?? root;
  mkdirSync(output, { recursive: true });
  const records: {
    path: string;
    body: unknown;
    status?: number;
    receipt?: unknown;
    injected: boolean;
  }[] = [];
  const list = () =>
    (JSON.parse(core("ls", "--all", "--json")) as { terminals: { address: string }[] }).terminals
      .map(({ address }) => address)
      .sort();
  const get = (address: string) =>
    JSON.parse(core("get", address, "--json")) as { pid: number; state: string };
  try {
    const { shell } = start();
    started = true;
    await writeSpaces(socket, [space("sp-lost-reply", "原 Space", shell)]);
    const before = {
      addresses: list(),
      shell: get(shell),
      document: (await layoutRpc(socket, "doc.get")).result,
    };
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const create = sidebar.getByRole("button", { name: "New Space on this computer" });
    await expect(create).toBeVisible();
    let injected = false;
    await page.route("**/api/layout/edit", async (route) => {
      const raw = route.request().postData() ?? "";
      const parsed = JSON.parse(raw) as { coreId?: unknown; version?: unknown; intent?: unknown };
      const intent = parsed.intent;
      const match =
        !!intent &&
        typeof intent === "object" &&
        "kind" in intent &&
        intent.kind === "create-terminal";
      if (!match) return route.continue();
      const record: (typeof records)[number] = {
        path: "/api/layout/edit",
        body: { coreId: parsed.coreId, version: parsed.version, intent },
        injected: false,
      };
      records.push(record);
      writeFileSync(join(output, "web-route-events.json"), JSON.stringify(records, null, 2));
      if (injected) return route.fulfill({ status: 403, json: { error: "control_denied" } });
      injected = true;
      const response = await route.fetch();
      record.status = response.status();
      record.receipt = await response.json();
      record.injected = true;
      writeFileSync(join(output, "web-route-events.json"), JSON.stringify(records, null, 2));
      // Drop only the reply delivered to the page after the server actually completes the request.
      await route.abort("failed");
    });
    await create.click();
    await expect.poll(() => records.filter((record) => record.injected).length).toBe(1);
    // Write evidence before product assertions so request, server receipt, and real core state are preserved even if the toast is missing.
    const afterAddresses = list();
    const added = afterAddresses.filter((address) => !before.addresses.includes(address));
    const after = {
      addresses: afterAddresses,
      added: added.map((address) => ({ address, ...get(address) })),
      shell: get(shell),
      document: (await layoutRpc(socket, "doc.get")).result,
    };
    writeFileSync(
      join(output, "web-lost-reply-snapshot.json"),
      JSON.stringify({ before, after, records }, null, 2),
    );
    expect(records[0]).toMatchObject({ status: 200, injected: true });
    expect(added).toHaveLength(1);
    expect(after.shell.pid).toBe(before.shell.pid);
    await expect(
      page.getByText("Could not confirm whether the Space was created. Check the sidebar first."),
    ).toBeVisible();
    await page.waitForTimeout(2_000);
    expect(records).toHaveLength(1);
    expect(list()).toEqual(afterAddresses);
    if (!added[0]) throw new Error("新终端地址缺失");
    expect(get(added[0]).pid).toBe(after.added[0]?.pid);
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Close toast" }).click();
    // A closed toast stays in the DOM while its exit animation runs; let it leave so the next one is the only match.
    await expect(
      page.getByText("Could not confirm whether the Space was created. Check the sidebar first."),
    ).toHaveCount(0);
    await create.click();
    await expect.poll(() => records.length).toBe(2);
    await expect(
      page.getByText("Could not confirm whether the Space was created. Check the sidebar first."),
    ).toBeVisible();
    await expect(
      page.getByText("Space was not created: this computer does not allow creating terminals."),
    ).toHaveCount(0);
    const firstIntent = (records[0]?.body as { intent: { id: string } }).intent;
    const secondIntent = (records[1]?.body as { intent: { id: string } }).intent;
    expect(secondIntent.id).toBe(firstIntent.id);
    expect(list()).toEqual(afterAddresses);
    expect(get(added[0]).pid).toBe(after.added[0]?.pid);
    console.log("真实 core 丢回复样本", JSON.stringify({ before, after, records }));
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("本机页面：明确拒绝新建 Space 时提示未创建且不启动终端", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-space-denied-");
  const socket = join(root, "hc.sock");
  const { core, start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  let release: (() => void) | undefined;
  try {
    const { shell } = start();
    started = true;
    await writeSpaces(socket, [space("sp-denied", "原 Space", shell)]);
    const list = () =>
      (JSON.parse(core("ls", "--all", "--json")) as { terminals: { address: string }[] }).terminals
        .map(({ address }) => address)
        .sort();
    const before = list();
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    let requests = 0;
    await page.route("**/api/layout/edit", async (route) => {
      const body = route.request().postData() ?? "";
      if (!body.includes('"create-terminal"')) return route.continue();
      requests += 1;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.fulfill({ status: 403, json: { error: "control_denied" } });
    });
    await page
      .getByRole("complementary", { name: "Sidebar" })
      .getByRole("button", { name: "New Space on this computer" })
      .click();
    await expect.poll(() => requests).toBe(1);
    await page.evaluate(() => {
      const original = Response.prototype.clone;
      Response.prototype.clone = function () {
        const copy = original.call(this);
        if (this.status === 403) {
          const read = copy.json.bind(copy);
          copy.json = async () => {
            Reflect.set(window, "spaceFailureWaiting", true);
            await new Promise<void>((resolve) =>
              Reflect.set(window, "releaseSpaceFailure", resolve),
            );
            return read();
          };
        }
        return copy;
      };
    });
    release?.();
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "spaceFailureWaiting")))
      .toBe(true);
    await page
      .getByRole("complementary", { name: "Sidebar" })
      .getByRole("button", { name: "New Space on this computer" })
      .evaluate((button) => {
        if (button instanceof HTMLButtonElement) button.click();
      });
    expect(requests).toBe(1);
    await page.getByRole("button", { name: "New terminal" }).click();
    const dialog = page.getByRole("dialog", { name: "New terminal" });
    await expect(dialog).toBeVisible();
    await page.evaluate(() => {
      const done: unknown = Reflect.get(window, "releaseSpaceFailure");
      if (typeof done === "function") done();
    });
    await expect(
      page.getByText("Space was not created: this computer does not allow creating terminals."),
    ).toBeVisible();
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Close toast" }).click();
    await expect(dialog).toBeVisible();
    expect(requests).toBe(1);
    expect(list()).toEqual(before);
  } finally {
    release?.();
    await page
      .evaluate(() => {
        const done: unknown = Reflect.get(window, "releaseSpaceFailure");
        if (typeof done === "function") done();
      })
      .catch(() => undefined);
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("browser: Search enters the Spaces Scope with the previous Space first and the current Space last, and Cmd+P stays with the browser (SIGO-748)", async ({
  page,
}) => {
  test.skip(!hc, "requires an isolated real hc");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-palette-spaces-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    await writeSpaces(socket, [
      space("sp-alpha", "Alpha Space", shell),
      space("sp-beta", "Beta Space", agent),
      space("sp-gamma", "Gamma Space", shell),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${local.href}?space=sp-alpha`);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(page.getByRole("tablist", { name: "Alpha Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    // Visits: Alpha, then Beta, then Alpha again; Beta is the previous Space.
    await page.waitForTimeout(600);
    await sidebar.getByRole("button", { name: "Beta Space" }).click();
    await expect(page.getByRole("tablist", { name: "Beta Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForTimeout(600);
    await sidebar.getByRole("button", { name: "Alpha Space" }).click();
    await expect(page.getByRole("tablist", { name: "Alpha Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForTimeout(600);

    // Web keeps the browser's print shortcut: Cmd+P / Ctrl+P is neither handled nor prevented by the page.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.addEventListener(
        "keydown",
        (event) => {
          if (event.key.toLowerCase() !== "p") return;
          // Read once dispatch has finished, after every page listener had its chance.
          setTimeout(() => {
            document.documentElement.dataset.printKey = String(event.defaultPrevented);
          });
        },
        true,
      );
    });
    await page.keyboard.press("ControlOrMeta+p");
    await expect(page.locator("html")).toHaveAttribute("data-print-key", "false");
    await expect(paletteOf(page)).toBeHidden();

    // Search, then `Spaces` Tab: the same order as Cmd+P on macOS Desktop.
    const palette = await openPalette(page);
    const search = palette.getByRole("combobox");
    await search.fill("Spaces");
    await search.press("Tab");
    await expect(palette.getByRole("button", { name: "Remove Spaces scope" })).toBeVisible();
    const rows = palette.locator('[data-kind="space"] [data-slot="palette-title"]');
    await expect(rows).toHaveText(["Beta Space", "Gamma Space", "Alpha Space"]);
    await expect(palette.locator('[data-kind="space"]').last()).toContainText("Current");
    await expect(palette.locator('[data-kind="space"]').first()).not.toContainText("Current");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Beta Space");
    // A typed query keeps match ranking, and the current Space stays last.
    await search.fill("space");
    await expect(rows.last()).toHaveText("Alpha Space");
    await search.fill("");
    await search.press("Enter");
    await expect(page).toHaveURL(/space=sp-beta/, { timeout: 20_000 });
    await expect(palette).toBeHidden();
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("desktop: Cmd+P opens Spaces, Cmd+P Enter switches back and forth, and quick switch opens only on Cmd release (SIGO-748) @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc || process.platform !== "darwin",
    "requires a macOS graphical session for Electron and an isolated hc",
  );
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-palette-switch-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { start, stop } = isolatedCore(root, socket);
  let started = false;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  const evidence = (name: string) => join(process.env.SIGO_EVIDENCE_DIR ?? root, name);
  try {
    const { agent, shell } = start();
    started = true;
    await writeSpaces(socket, [
      space("sp-alpha", "Alpha Space", shell),
      space("sp-beta", "Beta Space", agent),
      space("sp-gamma", "Gamma Space", shell),
    ]);
    app = await launchDesktop(root);
    const page = await app.firstWindow({ timeout: 10_000 });
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const tabs = (name: string) => page.getByRole("tablist", { name: `${name} tabs` });
    async function visit(name: string) {
      await sidebar.getByRole("button", { name }).click();
      await expect(tabs(name)).toBeVisible({ timeout: 20_000 });
      // Stay past the visit settle time so the Space counts as a visit (SIGO-738).
      await page.waitForTimeout(600);
    }
    await expect(sidebar.getByRole("button", { name: "Gamma Space" })).toBeVisible({
      timeout: 20_000,
    });
    await visit("Gamma Space");
    await visit("Beta Space");
    await visit("Alpha Space");

    const palette = paletteOf(page);
    const selected = palette.getByRole("option", { selected: true });
    const rows = palette.locator('[data-kind="space"] [data-slot="palette-title"]');
    const footer = palette.locator('[data-slot="palette-footer"]');

    // The native menu shows the chord as text only; the page handles the key.
    await expect
      .poll(() =>
        app!.evaluate(({ Menu }) => {
          const item = Menu.getApplicationMenu()?.getMenuItemById("search-spaces");
          return { label: item?.label, accelerator: item?.accelerator ?? null };
        }),
      )
      .toEqual({ label: "Search Spaces  ⌘P", accelerator: null });

    // First Cmd+P: Spaces Scope, previous Space selected, current Space last; releasing Cmd keeps it open.
    await nativeKeys(app, [CMD_DOWN, P_DOWN, ["keyUp", "P", "meta"], CMD_UP]);
    await expect(palette.getByRole("button", { name: "Remove Spaces scope" })).toBeVisible();
    await expect(palette.getByRole("combobox")).toHaveAttribute("placeholder", "Search Spaces");
    await expect(rows).toHaveText(["Beta Space", "Gamma Space", "Alpha Space"]);
    await expect(palette.locator('[data-kind="space"]').last()).toContainText("Current");
    await expect(selected).toContainText("Beta Space");
    await expect(footer).toContainText("↵ Open");
    await expect(footer).not.toContainText("Release ⌘ Open");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: evidence(`desktop-palette-spaces-${colorScheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: "light" });
    // Still open for typing after the release.
    await palette.getByRole("combobox").fill("gam");
    await expect(selected).toContainText("Gamma Space");
    await palette.getByRole("combobox").fill("");

    // Cmd+P Enter goes to the previous Space, and again comes back.
    await nativeKey(app, "Enter");
    await expect(page).toHaveURL(/space=sp-beta/, { timeout: 20_000 });
    await expect(palette).toBeHidden();
    await page.waitForTimeout(600);
    await nativeKey(app, "P", ["meta"]);
    await expect(selected).toContainText("Alpha Space");
    await expect(rows.last()).toHaveText("Beta Space");
    await nativeKey(app, "Enter");
    await expect(page).toHaveURL(/space=sp-alpha/, { timeout: 20_000 });
    await expect(palette).toBeHidden();
    await page.waitForTimeout(600);

    // Key repeat never arms quick switch: releasing Cmd after a held P leaves the Scope open with nothing opened.
    await nativeKeys(app, [CMD_DOWN, P_DOWN, P_REPEAT, P_REPEAT, P_REPEAT]);
    await expect(selected).toContainText("Beta Space");
    await expect(footer).not.toContainText("⌘P Next");
    await nativeKeys(app, [CMD_UP]);
    await expect(palette).toBeVisible();
    await expect(selected).toContainText("Beta Space");
    expect(page.url()).toContain("space=sp-alpha");

    // A later distinct Cmd+P on the open Scope starts quick switch and advances.
    await nativeKeys(app, [CMD_DOWN, P_DOWN]);
    await expect(selected).toContainText("Gamma Space");
    await expect(footer).toContainText("⌘P Next");
    await nativeKeys(app, [CMD_UP]);
    await expect(page).toHaveURL(/space=sp-gamma/, { timeout: 20_000 });
    await expect(palette).toBeHidden();
    await page.waitForTimeout(600);

    // Quick switch: a second distinct P while Cmd is held advances in recent order; release opens it.
    await nativeKeys(app, [CMD_DOWN, P_DOWN, ["keyUp", "P", "meta"]]);
    await expect(rows).toHaveText(["Alpha Space", "Beta Space", "Gamma Space"]);
    await expect(selected).toContainText("Alpha Space");
    await expect(footer).not.toContainText("⌘P Next");
    await nativeKeys(app, [P_DOWN]);
    await expect(selected).toContainText("Beta Space");
    await expect(selected).toContainText("⌘P");
    await expect(footer).toContainText("⌘P Next");
    await expect(footer).toContainText("Release ⌘ Open");
    await expect(footer).toContainText("esc Cancel");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: evidence(`desktop-palette-spaces-switching-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await nativeKeys(app, [P_DOWN]);
    await expect(selected).toContainText("Gamma Space");
    await nativeKeys(app, [P_DOWN]);
    await expect(selected).toContainText("Alpha Space");
    await nativeKeys(app, [CMD_UP]);
    await expect(page).toHaveURL(/space=sp-alpha/, { timeout: 20_000 });
    await expect(palette).toBeHidden();
    await page.waitForTimeout(600);

    // Esc cancels an armed quick switch and closes the palette; the later release opens nothing.
    // Both presses arrive in one burst, before the Spaces load: the second still counts.
    await nativeKeys(app, [CMD_DOWN, P_DOWN, P_DOWN]);
    await expect(rows).toHaveText(["Gamma Space", "Beta Space", "Alpha Space"]);
    await expect(selected).toContainText("Beta Space");
    await expect(footer).toContainText("esc Cancel");
    await nativeKeys(app, [
      ["keyDown", "Escape", "meta"],
      ["keyUp", "Escape", "meta"],
    ]);
    await expect(palette).toBeHidden();
    await nativeKeys(app, [CMD_UP]);
    await page.waitForTimeout(300);
    expect(page.url()).toContain("space=sp-alpha");

    // Focus loss cancels quick switch without opening anything; the Scope stays open.
    await nativeKeys(app, [CMD_DOWN, P_DOWN, P_DOWN]);
    await expect(footer).toContainText("Release ⌘ Open");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(footer).not.toContainText("Release ⌘ Open");
    await nativeKeys(app, [CMD_UP]);
    await page.waitForTimeout(300);
    await expect(palette).toBeVisible();
    expect(page.url()).toContain("space=sp-alpha");
    await nativeKey(app, "Escape");
    await nativeKey(app, "Escape");
    await expect(palette).toBeHidden();

    // IME composition cancels quick switch without opening anything.
    await nativeKeys(app, [CMD_DOWN, P_DOWN, P_DOWN]);
    await expect(footer).toContainText("Release ⌘ Open");
    await palette.getByRole("combobox").dispatchEvent("compositionstart", { data: "" });
    await expect(footer).not.toContainText("Release ⌘ Open");
    await nativeKeys(app, [CMD_UP]);
    await page.waitForTimeout(300);
    await expect(palette).toBeVisible();
    expect(page.url()).toContain("space=sp-alpha");
    console.log("Spaces quick switch", { agent, shell, url: page.url() });
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
