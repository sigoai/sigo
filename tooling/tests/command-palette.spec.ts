import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { installApiProbe } from "./api-probe.ts";
import { layoutRpc } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey, type Modifier } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F3 (SIGO-106): workbench toolbar and Desktop Shift+Cmd+P open the command palette; searches plain live terminals,
// agent-reported terminals, and Spaces; actions (new terminal, new Space, settings, add phone) work. On Web, Cmd+T stays with the browser so new terminals use the command palette.
// Expected values come from independent sources: terminal names/addresses are passed to hc at launch, and Spaces are written directly to core's herdr-app layout doc.
// Browser runs against Local workbench (Local owner identity, ADR-0014); Desktop tests only native shell capabilities: Shift+Cmd+P dispatched via Electron WebContents while terminal is focused,
// plus Desktop-only Cmd+T hint. Local page shares "Add phone" with Desktop (available whenever local environment is connected, SIGO-166).

const hc = process.env.SIGO_TEST_HC;

const PROBE = String.raw`
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'b': report('state=blocked:kind=question')
    elif command == 'w': report('state=working')
    elif command == 'q': sys.exit(0)
`;

function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  writeFileSync(join(root, "probe.py"), PROBE);
  return {
    core,
    start() {
      core("server", "start");
      const probe = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "palette-agent",
          "python3",
          "-u",
          join(root, "probe.py"),
        ),
      ) as { address: string };
      const shell = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "palette-shell",
          "/bin/sleep",
          "120",
        ),
      ) as { address: string };
      return { agent: probe.address, shell: shell.address };
    },
    report(address: string, command: string) {
      core("keys", address, command, "enter");
    },
    stop() {
      core("server", "stop");
    },
  };
}

function space(id: string, name: string, terminal: string, tabName = "Main") {
  return {
    id,
    name,
    folder: "",
    tabs: [
      {
        id: `tb-${id}`,
        name: tabName,
        root: {
          type: "row",
          id: `tb-${id}`,
          children: [{ id: `p-${id}`, type: "block", content: { terminal } }],
        },
      },
    ],
  };
}

async function writeSpaces(socketPath: string, spaces: object[]) {
  const read = await layoutRpc(socketPath, "doc.get");
  const version = (read.result as { version: number }).version;
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

const paletteOf = (page: Page) => page.getByRole("dialog", { name: "Command palette" });

async function openPalette(page: Page) {
  await page
    .getByRole("complementary", { name: "Sidebar" })
    .getByRole("button", { name: "Jump to terminal or Space" })
    .click();
  const palette = paletteOf(page);
  await expect(palette).toBeVisible();
  return palette;
}

async function searchPalette(page: Page, query: string) {
  const palette = await openPalette(page);
  await palette.getByPlaceholder("Search or run a command").fill(query);
  return palette;
}

test("browser: opens command palette from toolbar, searches terminals and Spaces, and runs actions", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-palette-web-");
  const socket = join(root, "hc.sock");
  const { core, start, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    await writeSpaces(socket, [
      space("sp-palette", "Palette Space", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    const layoutProbe = await installApiProbe(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "Jump to terminal or Space" })).toBeVisible({
      timeout: 20_000,
    });
    // Both Inbox reported terminals and layout plain terminals are visible in the sidebar.
    await expect(sidebar.locator(`[data-inbox-entry*='"${agent}"']`)).toBeVisible({
      timeout: 20_000,
    });

    // Click search box to open; New terminal appears without Cmd+T (reserved by browser on Web); local page has local environment connection so "Add phone" is listed.
    let palette = await openPalette(page);
    await palette.getByPlaceholder("Search or run a command").fill("New terminal");
    await expect(palette.getByRole("option", { name: /^New terminal/ })).toContainText("Unbound");
    await palette.getByPlaceholder("Search or run a command").fill("Add phone");
    await expect(palette.getByRole("option", { name: /^Add phone/ })).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("Settings");
    await expect(palette.getByRole("option", { name: /^Settings/ })).toBeVisible();

    // Plain live terminal: search by name and select to open. Present in layout -> focus in-place (SIGO-298) inside workbench,
    // without navigating to a single-terminal page. Already in the visible Space so URL stays unchanged.
    const focusedCard = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await palette.getByPlaceholder("Search or run a command").fill("palette-shell");
    await palette.getByRole("option", { name: /^palette-shell/ }).click();
    await expect(paletteOf(page)).toBeHidden();
    await expect(focusedCard).toContainText("palette-shell", { timeout: 20_000 });
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-palette-terminal.png"),
    });
    expect(page.url()).not.toContain("/terminals/");

    // Root search is Cmd+K / Ctrl+Shift+K on Web too, even from a focused terminal (SIGO-738); the toolbar still opens it.
    await page.getByRole("region", { name: "Terminal screen" }).first().focus();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+Shift+K");
    await expect(paletteOf(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(paletteOf(page)).toBeHidden();
    await sidebar.getByRole("button", { name: "Jump to terminal or Space" }).press("Enter");
    palette = paletteOf(page);
    await expect(palette).toBeVisible();
    // Agent-reported terminal (Inbox entry) is also searchable; in another Space -> switches in-place.
    await palette.getByPlaceholder("Search or run a command").fill("palette-agent");
    await palette.getByRole("option", { name: /^palette-agent/ }).click();
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await expect(focusedCard).toContainText("palette-agent");
    expect(page.url()).not.toContain("/terminals/");
    await page.goBack();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible();

    // Space: selecting it switches the main area to that Space.
    palette = await searchPalette(page, "Palette Space");
    await palette.getByRole("option", { name: /^Palette Space / }).click();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible({
      timeout: 20_000,
    });

    // On Web, Cmd+T is kept by the browser: page does not preventDefault and does not open the New terminal dialog.
    const browserKept = await page.evaluate((apple) => {
      const event = new KeyboardEvent("keydown", {
        key: "t",
        code: "KeyT",
        metaKey: apple,
        ctrlKey: !apple,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      return !event.defaultPrevented;
    }, process.platform === "darwin");
    expect(browserKept).toBe(true);
    const newTerminal = page.getByRole("dialog", { name: "New terminal" });
    await expect(newTerminal).toHaveCount(0);
    // The Web menu also leaves the browser's new-tab shortcut unassigned.
    const create = page.getByRole("region", { name: "Tab bar" }).getByRole("button", {
      name: "Create",
      exact: true,
    });
    await create.click();
    const createMenu = page.getByRole("menu", { name: "Create" });
    await expect(createMenu.getByRole("menuitem", { name: "Terminal", exact: true })).toHaveText(
      "Terminal",
    );
    await page.keyboard.press("Escape");
    await expect(create).toBeFocused();

    // Action: New terminal opens dialog, starts a login shell in a new tab, and labels/process are verified in core.
    palette = await searchPalette(page, "New terminal");
    await palette.getByRole("option", { name: /^New terminal/ }).click();
    await expect(newTerminal).toBeVisible();
    await expect(newTerminal.getByRole("button", { name: "Where" })).toContainText("Palette Space");
    await newTerminal.getByRole("radio", { name: /shell/ }).click();
    const title = newTerminal.getByLabel("Task name");
    await title.fill("网页任务");
    await title.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true });
    await expect(newTerminal).toBeVisible();
    await newTerminal.getByRole("button", { name: /Create/ }).click();
    await expect(newTerminal).toHaveCount(0);
    await expect(
      page
        .getByRole("tablist", { name: "Palette Space tabs" })
        .getByRole("tab", { name: "网页任务" }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    // Read the new terminal's address from the layout (first pane of the new tab), then verify in core.
    const layout = (await layoutRpc(socket, "doc.get")).result.value;
    const madeTab = layout.spaces[0].tabs.find(({ name }: { name: string }) => name === "网页任务");
    const made = { address: madeTab?.root.children[0].content.terminal as string };
    expect(made.address).toMatch(/^t\d+$/);
    const facts = JSON.parse(core("get", made.address, "--json"));
    expect(facts).toMatchObject({
      state: "live",
      labels: {
        "herdr.space": "sp-palette",
        "herdr.tab": madeTab?.id as string,
        "sigo.name": "网页任务",
      },
    });
    expect(facts.argv.slice(1)).toEqual(["-l"]);
    expect(facts.pid).toBeGreaterThan(0);
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-new-terminal.png"),
    });

    palette = await searchPalette(page, "Rename tab");
    await palette.getByRole("option", { name: /^Rename tab/ }).click();
    const tabName = page.getByLabel("Tab name");
    await expect(tabName).toBeFocused();
    await tabName.fill("未提交的名称");
    await tabName.press("Escape");
    const createdTab = page.getByRole("tab", { name: "网页任务" });
    await expect(createdTab).toBeVisible();

    await layoutProbe.holdReply("/api/layout/edit", '"close-tab"');
    try {
      palette = await searchPalette(page, "Close tab");
      await palette.getByRole("option", { name: /^Close tab/ }).click();
      await expect.poll(layoutProbe.held).toBe(1);
      await expect(create).toBeDisabled();
      palette = await searchPalette(page, "New terminal");
      const pending = palette.getByRole("option", { name: /^New terminal/ });
      await expect(pending).toHaveAttribute("aria-disabled", "true");
      await expect(pending).toContainText("Saving layout changes");
      // Esc clears the query first, then closes (ADR-0065).
      await palette.getByRole("combobox").press("Escape");
      await palette.getByRole("combobox").press("Escape");
    } finally {
      await layoutProbe.release();
    }
    await expect(createdTab).toHaveCount(0);
    const retained = JSON.parse(core("get", made.address, "--json"));
    expect(retained).toMatchObject({ state: "live", pid: facts.pid });

    // Action (SIGO-197): New Space opens no dialog; immediately creates a Space, initial tab, and shell and enters it, auto-naming from directory.
    palette = await searchPalette(page, "New Space");
    await palette.getByRole("option", { name: /^New Space/ }).click();
    const createdSpace = sidebar.getByRole("button", { name: basename(root) });
    await expect(createdSpace).toHaveAttribute("aria-pressed", "true", {
      timeout: 20_000,
    });
    await createdSpace.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename Space" }).click();
    const name = page.getByLabel("Space name");
    await name.fill("Palette Made");
    await name.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await expect(name).toBeVisible();
    await name.press("Enter");
    await expect(sidebar.getByRole("button", { name: "Palette Made" })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-palette-space.png"),
    });

    // Action: Settings opens the Web settings shell.
    palette = await searchPalette(page, "Settings");
    await palette.getByRole("option", { name: /^Settings/ }).click();
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible({
      timeout: 20_000,
    });
    console.log("浏览器命令面板", { agent, shell, url: page.url() });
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

test("browser: one Results list ranks Spaces, terminals, and Commands together, ignores IME keys, and opens with no request (SIGO-736)", async ({
  page,
}) => {
  test.skip(!hc, "requires an isolated real hc");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-palette-results-");
  const socket = join(root, "hc.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    await writeSpaces(socket, [
      space("sp-web", "sigo-web", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.locator(`[data-inbox-entry*='"${agent}"']`)).toBeVisible({
      timeout: 20_000,
    });
    await expect(sidebar.getByRole("button", { name: "sigo-web" })).toBeVisible({
      timeout: 20_000,
    });

    // Opening reads cached snapshots only: no request other than the sidebar's own layout poll starts.
    const opened: string[] = [];
    const onRequest = (request: { url: () => string }) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/") && pathname !== "/api/layout") opened.push(pathname);
    };
    page.on("request", onRequest);
    const palette = await openPalette(page);
    const search = palette.getByRole("combobox");
    // The empty palette (SIGO-738) lists the reported agent under Needs you from cached snapshots.
    await expect(palette.getByRole("option", { name: /^palette-agent/ })).toBeVisible();
    await page.waitForTimeout(1_000);
    page.off("request", onRequest);
    expect(opened).toEqual([]);

    // Word initials: `sw` finds sigo-web first, highlights s and w, and labels the row Space.
    await search.fill("sw");
    const first = palette.getByRole("option").first();
    await expect(first).toContainText("sigo-web");
    await expect(first.locator('[data-slot="palette-kind"]')).toHaveText("Space");
    await expect(first.locator('mark[data-slot="palette-hit"]')).toHaveText(["s", "w"]);
    await expect(palette.getByText("Results", { exact: true })).toBeVisible();

    // Kinds mix in one list: the reported agent (Needs you) and the plain shell are Terminal rows.
    await search.fill("palette");
    const terminals = palette.locator('[data-kind="terminal"]');
    await expect(terminals).toHaveCount(2);
    await expect(terminals.first()).toContainText("palette-agent");
    await expect(terminals.first().locator('[data-slot="palette-kind"]')).toHaveText("Terminal");
    await search.fill("add phone");
    await expect(
      palette.getByRole("option").first().locator('[data-slot="palette-kind"]'),
    ).toHaveText("Command");
    // DeskPalette `results` reference in both themes.
    await search.fill("p");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(palette.locator('[data-kind="terminal"]').first()).toBeVisible();
      await page.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, `web-palette-results-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // While an IME composes, Enter, Tab, and Escape belong to the IME: nothing runs, nothing closes.
    await search.fill("sw");
    const url = page.url();
    for (const key of ["Enter", "Tab", "Escape"]) {
      await search.dispatchEvent("keydown", { key, code: key, isComposing: true, keyCode: 229 });
      await expect(palette).toBeVisible();
      await expect(search).toBeFocused();
      await expect(search).toHaveValue("sw");
    }
    expect(page.url()).toBe(url);

    // No match shows the empty result, and Enter creates no Space.
    await search.fill("zzqx-no-such-thing");
    await expect(palette.getByText("No results found")).toBeVisible();
    await expect(palette.getByRole("option")).toHaveCount(0);
    await search.press("Enter");
    await expect(palette).toBeVisible();
    // Esc clears the query first, then closes (ADR-0065).
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(sidebar.locator('[data-slot="space-row"]')).toHaveCount(2);
    expect((await layoutRpc(socket, "doc.get")).result.value.spaces).toHaveLength(2);

    // Enter runs the selected first row.
    const reopened = await openPalette(page);
    await reopened.getByRole("combobox").fill("Probe Space");
    await reopened.getByRole("combobox").press("Enter");
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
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

test("browser: Scope chips lock by name and Tab, by > @ #, and go back with Esc and Backspace (SIGO-740)", async ({
  page,
}) => {
  test.skip(!hc, "requires an isolated real hc");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-palette-scope-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    await writeSpaces(socket, [
      space("sp-web", "sigo-web", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "sigo-web" })).toBeVisible({
      timeout: 20_000,
    });

    const palette = await openPalette(page);
    const search = palette.getByRole("combobox");
    const chip = (name: string) => palette.getByRole("button", { name: `Remove ${name} scope` });
    const footer = palette.locator('[data-slot="palette-footer"]');

    // Typing a Scope name and pressing Tab turns it into a chip (DeskPalette `spaces`).
    await search.fill("Spaces");
    await search.press("Tab");
    await expect(chip("Spaces")).toHaveText("Spaces");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(search).toHaveAttribute("placeholder", "Search Spaces");
    await expect(palette.locator('[data-kind="space"]')).toHaveCount(2);
    await expect(palette.locator("[data-kind]:not([data-kind=space])")).toHaveCount(0);
    await expect(palette.locator('[data-slot="palette-kind"]')).toHaveCount(0);
    await expect(palette.getByText("Spaces", { exact: true }).last()).toBeVisible();
    await expect(footer).toContainText("⌫ All results");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(chip("Spaces")).toBeVisible();
      await page.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, `web-palette-spaces-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // In the Scope a query only searches Spaces; Esc clears it, Backspace on the empty query removes the chip.
    await search.fill("probe");
    await expect(palette.getByRole("option")).toHaveCount(1);
    await expect(palette.getByRole("option").first()).toContainText("Probe Space");
    await expect(footer).toContainText("esc Clear");
    await search.press("Escape");
    await expect(palette).toBeVisible();
    await expect(search).toHaveValue("");
    await expect(chip("Spaces")).toBeVisible();
    // While an IME composes, Backspace and Tab do not change the Scope.
    await search.dispatchEvent("keydown", {
      key: "Backspace",
      code: "Backspace",
      isComposing: true,
      keyCode: 229,
    });
    await expect(chip("Spaces")).toBeVisible();
    await search.press("Backspace");
    await expect(chip("Spaces")).toHaveCount(0);
    await expect(search).toHaveAttribute("placeholder", "Search or run a command");
    await expect(footer).toContainText("esc Close");
    await search.fill("Spaces");
    await search.dispatchEvent("keydown", {
      key: "Tab",
      code: "Tab",
      isComposing: true,
      keyCode: 229,
    });
    await expect(chip("Spaces")).toHaveCount(0);
    await expect(search).toHaveValue("Spaces");

    // `>` is the Commands accelerator; Esc clears, then goes back, then closes.
    await search.fill(">add phone");
    await expect(chip("Commands")).toBeVisible();
    await expect(search).toHaveValue("add phone");
    await expect(palette.getByRole("option").first()).toContainText("Add phone");
    await expect(palette.locator("[data-kind]:not([data-kind=command])")).toHaveCount(0);
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(chip("Commands")).toBeVisible();
    await search.press("Escape");
    await expect(chip("Commands")).toHaveCount(0);
    await expect(palette).toBeVisible();

    // `@` locks Bots and `#` locks Tasks; the chip button also removes the Scope.
    await search.fill("@");
    await expect(chip("Bots")).toBeVisible();
    await search.press("Backspace");
    await search.fill("#");
    await expect(chip("Tasks")).toBeVisible();
    await chip("Tasks").click();
    await expect(chip("Tasks")).toHaveCount(0);
    await expect(search).toBeFocused();

    // With nothing deeper (a terminal is selected, not a Space), Tab keeps normal focus movement and the query stays.
    await search.fill("palette-shell");
    await expect(palette.getByRole("option").first()).toHaveAttribute("data-kind", "terminal");
    await search.press("Tab");
    await expect(search).not.toBeFocused();
    await expect(search).toHaveValue("palette-shell");
    await expect(palette.getByRole("button", { name: /Remove .* scope/ })).toHaveCount(0);

    // The Search Commands row locks the Commands Scope in place instead of reopening the palette.
    await search.fill("Search Commands");
    await search.press("Enter");
    await expect(chip("Commands")).toBeVisible();
    await expect(search).toHaveValue("");
    await search.press("Escape");
    await search.press("Escape");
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

test("browser: empty palette shows Recent and Needs you, and Cmd+K Enter returns to the previous Space (SIGO-738)", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-palette-recent-");
  const socket = join(root, "hc.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  const rootKey = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    await writeSpaces(socket, [
      space("sp-alpha", "Alpha Space", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${local.href}?space=sp-alpha`);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.locator(`[data-inbox-entry*='"${agent}"']`)).toBeVisible({
      timeout: 20_000,
    });
    const palette = paletteOf(page);
    const selected = palette.getByRole("option", { selected: true });
    const headings = palette.locator("[cmdk-group-heading]");

    // First visit only: nothing before the current Space, so the list is unselected and Enter runs nothing.
    await expect(page.getByRole("tablist", { name: "Alpha Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForTimeout(600);
    await page.keyboard.press(rootKey);
    await expect(palette).toBeVisible();
    await expect(palette.getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "Search or run a command",
    );
    await expect(headings).toHaveText(["Needs you"]);
    await expect(palette.getByRole("option", { name: /^palette-agent/ })).toBeVisible();
    await expect(selected).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(palette).toBeVisible();
    expect(page.url()).toContain("space=sp-alpha");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    // The sidebar moves to Probe Space; one navigation records one visit.
    await sidebar.getByRole("button", { name: "Probe Space" }).click();
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await page.waitForTimeout(600);
    await page.keyboard.press(rootKey);
    await expect(headings).toHaveText(["Recent", "Needs you"]);
    await expect(selected).toContainText("Alpha Space");
    await expect(palette.locator('[data-kind="space"]')).toHaveCount(1);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, `web-palette-empty-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // Cmd+K Enter returns to the previous place.
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/space=sp-alpha/, { timeout: 20_000 });
    await expect(palette).toBeHidden();
    await page.waitForTimeout(600);

    // A Command that leaves the destination unchanged does not change Recent.
    await page.keyboard.press(rootKey);
    await palette.getByRole("combobox").fill("Add phone");
    await palette.getByRole("combobox").press("Enter");
    const addPhone = page.getByRole("dialog", { name: "Add phone" });
    await expect(addPhone).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(addPhone).toHaveCount(0);
    await page.keyboard.press(rootKey);
    await expect(selected).toContainText("Probe Space");

    // Recent survives a reload (device-local Palette memory).
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.getByRole("tablist", { name: "Alpha Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await page.keyboard.press(rootKey);
    await expect(selected).toContainText("Probe Space");
    await expect(headings.first()).toHaveText("Recent");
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

test("browser: Cmd+K opens the selected item's action panel with searchable actions, Favorites persist, and Cmd+Enter only opens beside when it can (SIGO-741)", async ({
  page,
}) => {
  test.skip(!hc, "requires an isolated real hc");
  test.setTimeout(120_000);
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const root = mkdtempSync("/tmp/sigo-palette-actions-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    await writeSpaces(socket, [
      space("sp-web", "sigo-web", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "sigo-web" })).toBeVisible({
      timeout: 20_000,
    });
    // Open sigo-web (Enter runs the row's primary Command) so the main area has a focused pane on this core.
    const opener = await openPalette(page);
    await opener.getByRole("combobox").fill("sigo-web");
    await opener.getByRole("combobox").press("Enter");
    const current = sidebar.locator('[data-slot="space-row"][aria-pressed="true"]');
    await expect(current).toContainText("sigo-web", { timeout: 20_000 });
    await expect(
      page.locator('[data-scene-role="active"] [data-slot="pane-card"][data-focused="true"]'),
    ).toBeVisible({ timeout: 20_000 });

    const palette = await openPalette(page);
    const search = palette.getByRole("combobox");

    // No selected row (no results): Cmd+K opens nothing and keeps the palette open with the query.
    await search.fill("zzqx-no-such-thing");
    await expect(palette.getByRole("option")).toHaveCount(0);
    await page.keyboard.press(`${mod}+k`);
    await expect(palette).toBeVisible();
    await expect(palette.getByRole("region", { name: /^Actions for/ })).toHaveCount(0);
    await expect(search).toHaveValue("zzqx-no-such-thing");
    await expect(palette).not.toContainText("Actions");

    // A Space has no alternate open place: no Cmd+Enter hint, and Cmd+Enter does not fall back to a normal open.
    await search.fill("Probe Space");
    await expect(palette.getByRole("option").first()).toContainText("Probe Space");
    await expect(palette).toContainText("↵ Open");
    await expect(palette).toContainText("Actions");
    await expect(palette).not.toContainText("Open in right pane");
    const before = page.url();
    await page.keyboard.press(`${mod}+Enter`);
    await expect(palette).toBeVisible();
    expect(page.url()).toBe(before);

    // Cmd+K on the selected Space opens its action panel (DeskPalette `actions`); the Results stay behind it.
    await search.fill("sigo-web");
    await expect(palette.getByRole("option").first()).toContainText("sigo-web");
    await page.keyboard.press(`${mod}+k`);
    const panel = palette.getByRole("region", { name: "Actions for sigo-web" });
    await expect(panel).toBeVisible();
    const actions = panel.getByRole("option");
    await expect(actions).toHaveText([/^Open↵$/, /^Add to Favorites(⇧⌘F|Ctrl\+Shift\+F)$/]);
    await expect(panel.getByPlaceholder("Search actions")).toBeFocused();
    await expect(palette).toContainText("↵ Choose");
    await expect(palette).toContainText("esc Back");
    await expect(palette.locator('[data-kind="space"]').first()).toBeVisible();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, `web-palette-actions-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // Actions are searchable; choosing Add to Favorites persists it at once and returns to the list.
    await panel.getByPlaceholder("Search actions").fill("fav");
    await expect(actions).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(panel).toHaveCount(0);
    await expect(search).toBeFocused();
    const favorites = () =>
      page.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith("sigo:palette-favorites:v1:"))
          .map((key) => localStorage.getItem(key) ?? ""),
      );
    await expect.poll(favorites).toEqual([expect.stringContaining('\\"sp-web\\"')]);
    await page.keyboard.press(`${mod}+k`);
    await expect(panel.getByRole("option", { name: /^Remove from Favorites/ })).toBeVisible();
    // The shown chord runs the action, as the row says.
    await page.keyboard.press(`${mod}+Shift+f`);
    await expect(panel).toHaveCount(0);
    await expect.poll(favorites).toEqual([expect.not.stringContaining("sp-web")]);

    // Esc in the action panel goes back to the list instead of closing the palette.
    await page.keyboard.press(`${mod}+k`);
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(palette).toBeVisible();
    await expect(search).toBeFocused();

    // A terminal on the focused pane's core can open beside it: the hint, the action, and Cmd+Enter agree.
    await search.fill("palette-agent");
    await expect(palette.getByRole("option").first()).toContainText("palette-agent");
    await expect(palette).toContainText(
      `${process.platform === "darwin" ? "⌘↵" : "Ctrl+↵"} Open in right pane`,
    );
    await page.keyboard.press(`${mod}+k`);
    const terminalPanel = palette.getByRole("region", { name: "Actions for palette-agent" });
    await expect(terminalPanel.getByRole("option")).toHaveText([
      /^Open↵$/,
      /^Open in right pane(⌘↵|Ctrl\+↵)$/,
      /^Add to Favorites/,
    ]);
    await terminalPanel.getByRole("option", { name: /^Open in right pane/ }).click();
    await expect(palette).toHaveCount(0);
    await expect
      .poll(async () => {
        const doc = (await layoutRpc(socket, "doc.get")).result as {
          value: { spaces: { id: string; tabs: { root: object }[] }[] };
        };
        return JSON.stringify(doc.value.spaces.find(({ id }) => id === "sp-web")?.tabs[0]?.root);
      })
      .toContain(agent);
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

test("browser: Tab on a Space goes inside to its terminals by tab, Enter focuses one, Cmd+Enter opens it beside, and Esc steps back (SIGO-743)", async ({
  page,
}) => {
  test.skip(!hc, "requires an isolated real hc");
  test.setTimeout(150_000);
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const root = mkdtempSync("/tmp/sigo-palette-inside-");
  const socket = join(root, "hc.sock");
  const { core, start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    const dev = (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "palette-dev",
          "/bin/sleep",
          "120",
        ),
      ) as { address: string }
    ).address;
    const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    // `sigo` has two tabs (DeskPalette `inside`): `main` holds the agent and `web` holds palette-dev.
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
            root: { id: "r-web", type: "row", children: [block("p-dev", dev)] },
          },
        ],
      },
      space("sp-other", "Other Space", shell),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "Other Space" })).toBeVisible({
      timeout: 20_000,
    });
    // Show Other Space so the main area has a focused pane on this core (a right-pane target).
    const opener = await openPalette(page);
    await opener.getByRole("combobox").fill("Other Space");
    await opener.getByRole("combobox").press("Enter");
    const current = sidebar.locator('[data-slot="space-row"][aria-pressed="true"]');
    await expect(current).toContainText("Other Space", { timeout: 20_000 });
    await expect(
      page.locator('[data-scene-role="active"] [data-slot="pane-card"][data-focused="true"]'),
    ).toBeVisible({ timeout: 20_000 });

    const palette = await openPalette(page);
    const search = palette.getByRole("combobox");
    const footer = palette.locator('[data-slot="palette-footer"]');
    const leave = palette.getByRole("button", { name: "Leave sigo" });
    const options = palette.getByRole("option");
    const enterSigo = async () => {
      await search.fill("sigo");
      await expect(options.first()).toContainText("sigo");
      await expect(options.first()).toHaveAttribute("data-kind", "space");
      await search.press("Tab");
      await expect(leave).toBeVisible();
    };

    // Tab on the selected Space goes inside: the Space is the chip, rows are its terminals grouped by tab.
    await enterSigo();
    await expect(leave).toHaveText("sigo");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(search).toHaveAttribute("placeholder", "Search in sigo");
    await expect(palette.locator("[cmdk-group-heading]")).toHaveText([
      "Tab 1 · main",
      "Tab 2 · web",
    ]);
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("palette-agent");
    await expect(options.nth(1)).toContainText("palette-dev");
    await expect(palette.locator("[data-kind]:not([data-kind=terminal])")).toHaveCount(0);
    await expect(palette.locator('[data-slot="palette-kind"]')).toHaveCount(0);
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
    // Select tab shortcuts act on the current Space only, so another Space's tabs show none.
    await expect(palette.locator('[data-slot="command-shortcut"]')).toHaveCount(0);
    await expect(footer).toContainText("↵ Open");
    await expect(footer).toContainText(
      `${process.platform === "darwin" ? "⌘↵" : "Ctrl+↵"} Open in right pane`,
    );
    await expect(footer).toContainText("esc Back");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(leave).toBeVisible();
      await page.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, `web-palette-inside-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // A query searches inside the Space only; Esc clears it, goes back one level, then closes.
    await search.fill("dev");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("palette-dev");
    await expect(palette.locator("[cmdk-group-heading]")).toHaveText(["Tab 2 · web"]);
    await expect(footer).toContainText("esc Clear");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(leave).toBeVisible();
    await search.press("Escape");
    await expect(leave).toHaveCount(0);
    await expect(palette).toBeVisible();
    await expect(search).toHaveAttribute("placeholder", "Search or run a command");
    await expect(footer).toContainText("esc Close");
    await search.press("Escape");
    await expect(palette).toBeHidden();

    // Going inside from the Spaces Scope comes back to the Spaces chip; the chip button also leaves the Space.
    const again = await openPalette(page);
    await again.getByRole("combobox").fill("Spaces");
    await again.getByRole("combobox").press("Tab");
    await expect(again.getByRole("button", { name: "Remove Spaces scope" })).toBeVisible();
    await enterSigo();
    await expect(again.getByRole("button", { name: "Remove Spaces scope" })).toHaveCount(0);
    await search.press("Escape");
    await expect(leave).toHaveCount(0);
    await expect(again.getByRole("button", { name: "Remove Spaces scope" })).toBeVisible();
    await search.fill("sigo");
    await search.press("Tab");
    await leave.click();
    await expect(again.getByRole("button", { name: "Remove Spaces scope" })).toBeVisible();
    await expect(search).toBeFocused();
    await search.press("Escape");
    await search.press("Escape");
    await expect(palette).toBeHidden();

    // Cmd+Enter on a terminal inside opens it in the right pane beside the focused pane of Other Space.
    await openPalette(page);
    await enterSigo();
    await page.keyboard.press(`${mod}+Enter`);
    await expect(palette).toHaveCount(0);
    await expect
      .poll(async () => {
        const doc = (await layoutRpc(socket, "doc.get")).result as {
          value: { spaces: { id: string; tabs: { root: object }[] }[] };
        };
        return JSON.stringify(doc.value.spaces.find(({ id }) => id === "sp-other")?.tabs[0]?.root);
      })
      .toContain(agent);

    // Enter on a terminal inside focuses it: its Space shows with that terminal's pane focused.
    await openPalette(page);
    await enterSigo();
    await search.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await search.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(current).toContainText("sigo", { timeout: 20_000 });
    await expect(
      page.locator(
        '[data-scene-role="active"] [data-layout-pane="p-dev"] [data-slot="pane-card"][data-focused="true"]',
      ),
    ).toBeVisible({ timeout: 20_000 });

    // Tab rows show the effective Select tab shortcut. The browser keeps Cmd/Ctrl+digits, so Web has none to show
    // even inside the current Space (the Desktop spec covers `⌘1`).
    await openPalette(page);
    await search.fill("Select tab 1");
    await expect(options.first()).toContainText("Select tab 1");
    await expect(options.first().locator('[data-slot="command-shortcut"]')).toHaveText("Unbound");
    await search.fill("");
    await enterSigo();
    await expect(palette.locator('[data-slot="command-shortcut"]')).toHaveCount(0);
    await search.press("Escape");
    await search.press("Escape");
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

// SIGO-231: deep links, keyboard round-trips, disabled reason when Space is missing, and Web printing fallback.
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
test("退场期间共享布局切换标签会取消重命名并归还焦点", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-palette-target-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    const initial = space("sp-target", "Target Space", shell, "原标签");
    const next = space("sp-replacement", "Replacement", agent, "替补标签");
    await writeSpaces(socket, [{ ...initial, tabs: [...initial.tabs, ...next.tabs] }]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(local.href);
    await expect(page.getByRole("tab", { name: "原标签" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const trigger = page.getByRole("button", { name: "Jump to terminal or Space" });
    await trigger.press("Enter");

    const dialog = paletteOf(page);
    await dialog.getByRole("combobox").fill("Rename tab");
    const departing = page.locator("[data-command-palette]");
    // Extend exit window only to give the peer request a deterministic window while keeping the app's own exit animation.
    await departing.evaluate((element) => {
      element.style.animationDuration = "1200ms";
    });
    await dialog.getByRole("option", { name: /^Rename tab/ }).click();
    await expect(departing).toHaveAttribute("data-state", "closed");

    // Simulate another client on the same isolated core updating the shared layout directly.
    await writeSpaces(socket, [{ ...initial, tabs: next.tabs }]);
    await expect(page.getByRole("tab", { name: "替补标签", includeHidden: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(departing).toHaveAttribute("data-state", "closed");
    await expect(departing).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.getByLabel("Tab name")).toHaveCount(0);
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

async function expectModalAxe(page: Page, selector: string) {
  const violations = await page.evaluate(async (target) => {
    const { axe } = window as typeof window & {
      axe: { run(context: string, options: unknown): Promise<{ violations: unknown[] }> };
    };
    const { violations } = await axe.run(target, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return violations;
  }, selector);
  expect(violations).toEqual([]);
}

test("desktop: opens command palette with platform shortcut and restores focus to terminal @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(120_000);
  const apple = process.platform === "darwin";
  const primary: Modifier = apple ? "meta" : "control";
  // Root search is Cmd+K / Ctrl+Shift+K (SIGO-738); Cmd+Shift+P / Ctrl+Shift+P opens the Commands Scope (SIGO-740).
  const paletteKey = "K";
  const paletteModifiers: Modifier[] = apple ? ["meta"] : ["control", "shift"];
  const root = mkdtempSync("/tmp/sigo-palette-desk-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  let started = false;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    await writeSpaces(socket, [
      space("sp-palette", "Palette Space", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    app = await launchDesktop(root);
    const page = await app.firstWindow({ timeout: 10_000 });
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "Jump to terminal or Space" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(sidebar.locator(`[data-inbox-entry*='"${agent}"']`)).toBeVisible({
      timeout: 20_000,
    });

    const searchButton = sidebar.getByRole("button", { name: "Jump to terminal or Space" });
    await searchButton.focus();
    await nativeKey(app, "F8");
    await expect(searchButton).toBeFocused();
    await expect
      .poll(() =>
        app!.evaluate(({ BrowserWindow, Menu }) => ({
          focused: BrowserWindow.getFocusedWindow() !== null,
          enabled: Menu.getApplicationMenu()?.getMenuItemById("keyboard-settings")?.enabled,
        })),
      )
      .toEqual({ focused: true, enabled: true });
    await page.evaluate(() => {
      const host: unknown = Reflect.get(window, "desktopWorkbench");
      if (!host || typeof host !== "object" || !("shortcuts" in host))
        throw new Error("缺少桌面快捷键桥");
      const { shortcuts } = host;
      if (
        !shortcuts ||
        typeof shortcuts !== "object" ||
        !("onCommand" in shortcuts) ||
        typeof shortcuts.onCommand !== "function"
      )
        throw new Error("缺少原生菜单命令订阅");
      shortcuts.onCommand((command: unknown) => {
        if (typeof command !== "object" || command === null || !("action" in command)) return;
        if (command.action !== "keyboard-settings") return;
        const data = document.documentElement.dataset;
        data.keyboardMenuDispatches = String(Number(data.keyboardMenuDispatches ?? 0) + 1);
      });
    });
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("keyboard-settings")?.click(),
    );
    await expect(page.locator("html")).toHaveAttribute("data-keyboard-menu-dispatches", "1");
    const keyboardSettings = page.getByRole("dialog", { name: "Settings" });
    await expect(keyboardSettings.getByRole("heading", { name: "Shortcuts" })).toBeVisible();
    await expect(keyboardSettings).toContainText("Managed by system");
    await keyboardSettings.getByRole("button", { name: "Close settings" }).click();
    await expect(keyboardSettings).toBeHidden();

    // View > Search Commands opens the palette in the Commands Scope (SIGO-740); Esc goes back to the root, then closes.
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("search-commands")?.click(),
    );
    const commandsPalette = paletteOf(page);
    const commandsChip = commandsPalette.getByRole("button", { name: "Remove Commands scope" });
    await expect(commandsChip).toBeVisible();
    await expect(commandsPalette.getByRole("combobox")).toBeFocused();
    await expect(commandsPalette.getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "Search Commands",
    );
    await expect(commandsPalette.locator("[data-kind]:not([data-kind=command])")).toHaveCount(0);
    await expect(commandsPalette.getByRole("option", { name: /^New tab/ })).toBeVisible();
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-palette-commands-scope.png"),
    });
    await nativeKey(app, "Escape");
    await expect(commandsChip).toHaveCount(0);
    await expect(commandsPalette).toBeVisible();
    await nativeKey(app, "Escape");
    await expect(commandsPalette).toBeHidden();

    // Cmd+Shift+P / Ctrl+Shift+P opens the Commands Scope from the terminal.
    const terminalOutput = page.getByRole("region", { name: "Terminal screen" }).first();
    await terminalOutput.focus();
    await nativeKey(app, "P", [primary, "shift"]);
    await expect(
      paletteOf(page).getByRole("button", { name: "Remove Commands scope" }),
    ).toBeVisible();
    await nativeKey(app, "Escape");
    await nativeKey(app, "Escape");
    await expect(paletteOf(page)).toBeHidden();
    await terminalOutput.focus();

    // The root shortcut opens the palette (never terminal clear); closing returns focus to the terminal.
    await nativeKey(app, paletteKey, paletteModifiers);
    let palette = paletteOf(page);
    await expect(palette).toBeVisible();
    await nativeKey(app, paletteKey, paletteModifiers, 1);
    if (process.platform === "darwin") {
      // Inside the palette Cmd+K belongs to the selected row's action panel and never closes it (SIGO-741).
      await expect(palette).toBeVisible();
      const panel = palette.getByRole("region", { name: /^Actions for/ });
      if (await panel.count()) await nativeKey(app, "Escape");
      await expect(panel).toHaveCount(0);
      await nativeKey(app, "Escape");
    }
    await expect(palette).toBeHidden();
    await expect(terminalOutput).toBeFocused();

    // Reopen during real exit animation: a late close callback must not clear the newly opened palette's focus-restore target.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // Esc closes: inside the palette Cmd+K opens the action panel instead (SIGO-741).
    await nativeKey(app, paletteKey, paletteModifiers);
    await expect(palette.getByRole("combobox")).toBeFocused();
    await nativeKey(app, "Escape");
    await expect(page.locator("[data-command-palette]")).toHaveAttribute("data-state", "closed");
    await nativeKey(app, paletteKey, paletteModifiers);
    await expect(palette.getByRole("combobox")).toBeFocused();
    await nativeKey(app, "Escape");
    await expect(terminalOutput).toBeFocused();
    await page.emulateMedia({ reducedMotion: "reduce" });

    await nativeKey(app, paletteKey, paletteModifiers);
    await expect(palette).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("New t");
    await expect(palette.getByRole("option", { name: /^New tab/ })).toContainText(
      apple ? "⌘T" : "Ctrl+Shift+T",
    );
    await expect(palette.getByRole("option", { name: /^New terminal/ })).toContainText("Unbound");
    await palette.getByPlaceholder("Search or run a command").fill("Add phone");
    await expect(palette.getByRole("option", { name: /^Add phone/ })).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("palette-agent");
    await palette.getByRole("option", { name: /^palette-agent/ }).click();
    // Present in layout: switches in-place to its Space and pane (SIGO-298) without entering the single-terminal page.
    const focusedCard = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await expect(focusedCard).toContainText("palette-agent");
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-palette-terminal.png"),
    });
    expect(page.url()).not.toContain("/terminals/");
    // Stay past the visit settle time so Probe Space counts as a visit (SIGO-738).
    await page.waitForTimeout(600);
    await page.goBack();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible();

    // Click search box to open; both plain terminals and Spaces are searchable. palette-shell is in the current Space so focus moves to its pane.
    palette = await searchPalette(page, "palette-shell");
    await palette.getByRole("option", { name: /^palette-shell/ }).click();
    await expect(focusedCard).toContainText("palette-shell", { timeout: 20_000 });
    expect(page.url()).not.toContain("/terminals/");
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible();

    palette = await searchPalette(page, "Palette Space");
    await palette.getByRole("option", { name: /^Palette Space / }).click();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-palette-space.png"),
    });

    // Cmd+K Enter returns to the previous place: the empty palette preselects Probe Space under Recent (SIGO-738).
    await page.getByRole("region", { name: "Terminal screen" }).first().focus();
    await nativeKey(app, paletteKey, paletteModifiers);
    palette = paletteOf(page);
    await expect(palette.getByRole("option", { selected: true })).toContainText("Probe Space");
    await expect(palette.locator("[cmdk-group-heading]").first()).toHaveText("Recent");
    await nativeKey(app, "Enter");
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await expect(palette).toBeHidden();

    // Actions: Add phone (prompts to sign in when signed out) and Settings.
    palette = await searchPalette(page, "Add phone");
    await palette.getByRole("option", { name: /^Add phone/ }).click();
    const addPhone = page.getByRole("dialog", { name: "Add phone" });
    await expect(addPhone).toContainText("Sign in to your account");
    await addPhone.getByRole("button", { name: "Close" }).click();
    await expect(addPhone).toHaveCount(0);

    palette = await searchPalette(page, "Settings");
    await palette.getByRole("option", { name: /^Settings/ }).click();
    await expect(page.getByRole("region", { name: "Local core" })).toContainText(
      "Connected to local herdr-core",
      { timeout: 20_000 },
    );
    console.log("桌面命令面板", { agent, shell, url: page.url() });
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

type NativeKeyEvent = readonly [type: "keyDown" | "keyUp", keyCode: string, ...modifiers: string[]];

/** Raw native key events through the main-process input path, so Cmd can stay held across presses. */
async function nativeKeys(
  app: Awaited<ReturnType<typeof launchDesktop>>,
  events: readonly NativeKeyEvent[],
) {
  await app.evaluate(({ BrowserWindow }, sequence) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.show();
    win.focus();
    win.webContents.focus();
    for (const [type, keyCode, ...modifiers] of sequence)
      win.webContents.sendInputEvent({
        type,
        keyCode,
        modifiers: modifiers as NonNullable<Electron.KeyboardInputEvent["modifiers"]>,
      });
  }, events);
}

const CMD_DOWN: NativeKeyEvent = ["keyDown", "Meta", "meta"];
const CMD_UP: NativeKeyEvent = ["keyUp", "Meta"];
const P_DOWN: NativeKeyEvent = ["keyDown", "P", "meta"];
const P_REPEAT: NativeKeyEvent = ["keyDown", "P", "meta", "isautorepeat"];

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
