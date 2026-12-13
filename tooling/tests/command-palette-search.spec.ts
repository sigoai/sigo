import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  isolatedCore,
  openPalette,
  paletteOf,
  space,
  writeSpaces,
} from "./command-palette-fixture.ts";
import { layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F3 (SIGO-106): workbench toolbar and Desktop Shift+Cmd+P open the command palette; searches plain live terminals,
// agent-reported terminals, and Spaces; actions (new terminal, new Space, settings, add phone) work. On Web, Cmd+T stays with the browser so new terminals use the command palette.
// Expected values come from independent sources: terminal names/addresses are passed to hc at launch, and Spaces are written directly to core's herdr-app layout doc.
// Browser runs against Local workbench (Local owner identity, ADR-0014); Desktop tests only native shell capabilities: Shift+Cmd+P dispatched via Electron WebContents while terminal is focused,
// plus Desktop-only Cmd+T hint. Local page shares "Add phone" with Desktop (available whenever local environment is connected, SIGO-166).

const hc = process.env.SIGO_TEST_HC;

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
