import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { enterSpace, startLoggedProgram } from "./web-space-page.ts";
import { startProgram } from "./web-terminal-program.ts";

// Files and changes beside the panes of a Space, on a real isolated core behind the local Relay.

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

/** One core and one repository for the specs of a file. Each test gets its own program and page. */
export function useWebFiles(name: string) {
  const state: Partial<{
    root: string;
    core: Awaited<ReturnType<typeof startCore>>;
    linked: LinkedEnvironment;
    repo: FilesRepoFixture;
  }> = {};
  let pages: Page[] = [];
  const need = <Key extends keyof typeof state>(key: Key) => {
    const value = state[key];
    if (value === undefined) throw new Error(`${key} is ready only inside a test.`);
    return value as NonNullable<(typeof state)[Key]>;
  };

  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.beforeAll(async ({ browser }) => {
    state.root = mkdtempSync(`/tmp/hb-${name}-`);
    state.core = await startCore(join(state.root, "core"), `${name}-probe`);
    state.linked = await startLinkedEnvironment({
      browser,
      root: state.root,
      coreSocket: state.core.socketPath,
    });
  });
  test.beforeEach(() => {
    state.repo = createFilesRepoFixture(`sigo-${name}-`);
  });
  test.afterEach(async () => {
    for (const page of pages.splice(0)) await page.context().close();
    state.repo?.cleanup();
  });
  test.afterAll(async () => {
    await cleanUp(
      () => state.linked?.dispose(),
      () => state.core?.stop(),
    );
    if (state.root) rmSync(state.root, { recursive: true, force: true });
  });

  return {
    core: () => need("core"),
    linked: () => need("linked"),
    repo: () => need("repo"),
    startProgram: (cwd: string) => startLoggedProgram(need("core"), need("root"), cwd),
    /** A program that also prints what a test gives it. */
    startPrinter: (cwd: string) => startProgram(need("core"), need("root"), cwd),
    async openSpace(browser: Browser, space: string, options: BrowserContextOptions = {}) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        ...options,
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const page = await context.newPage();
      pages.push(page);
      await need("linked").signIn(page);
      await page.goto(need("linked").remoteHref);
      await enterSpace(page, space);
      return page;
    },
  };
}

export const rail = (page: Page) => page.locator('[data-slot="files-rail"]');
export const tree = (page: Page) => rail(page).getByRole("tree");
export const row = (page: Page, name: string) =>
  tree(page)
    .getByRole("treeitem")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
export const changedFiles = (page: Page) =>
  rail(page).getByRole("list", { name: "Changed files" }).getByRole("button");
export const filePeek = (page: Page) => page.locator('[data-slot="file-peek"]');
export const changesSheet = (page: Page) => page.locator('[data-slot="changes-sheet"]');
export const filePane = (page: Page) => page.locator('[data-slot="file-pane"]:visible');

export async function showRail(page: Page, tab: "Files" | "Changes") {
  const button = page.locator('[data-slot="tab-strip"]').getByRole("button", { name: tab });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  await expect(rail(page)).toBeVisible();
}

export async function expectAccessible(page: Page, selector: string) {
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async (include) => {
    const axe = Reflect.get(window, "axe") as {
      run(
        context: { include: string[] },
        options: unknown,
      ): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }>;
    };
    const result = await axe.run(
      { include: [include] },
      {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      },
    );
    return result.violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
  }, selector);
  expect(violations).toEqual([]);
}
