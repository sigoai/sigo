import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Browser, type Locator, type Page } from "@playwright/test";

import type { startCore } from "./core-fixture.ts";
import type { LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf } from "./web-shell-page.ts";

// The page of a Space in the Web workbench, and programs that tell what they get from it.

/**
 * Writes its process id to `argv[1].pid`, every byte it reads to `argv[1]`, and each terminal size
 * that it sees to a line of `argv[1].sizes`.
 */
const PROGRAM = `
import os, select, sys, tty
log = sys.argv[1]
tty.setraw(0)
with open(log + ".pid", "w") as out: out.write(str(os.getpid()))
os.write(1, b"READY " + os.path.basename(log).encode())
size = None
while True:
    current = os.get_terminal_size(0)
    if current != size:
        size = current
        with open(log + ".sizes", "a") as out: out.write(f"{size.columns}x{size.lines}\\n")
    if select.select([0], [], [], 0.02)[0]:
        data = os.read(0, 65536)
        if not data: break
        with open(log, "ab") as out: out.write(data)
`;

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** Whether the process whose id is in this file runs. */
export function running(pidFile: string): boolean {
  const pid = Number(read(pidFile).trim() || Number.NaN);
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let programs = 0;

export function startLoggedProgram(
  core: Awaited<ReturnType<typeof startCore>>,
  root: string,
  cwd?: string,
) {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  programs += 1;
  const name = `program-${programs}`;
  const log = join(root, name);
  const address = core.runChild(null, name, ["python3", "-c", PROGRAM, log], cwd);
  return {
    address,
    name,
    received: () => read(log),
    running: () => running(`${log}.pid`),
    /** Every size so far, the one it started with first. */
    sizes: () => read(`${log}.sizes`).split("\n").filter(Boolean),
  };
}

export async function openComputerPage(
  browser: Browser,
  linked: LinkedEnvironment,
  userAgent?: string,
): Promise<Page> {
  const page = await (await browser.newContext({ ...(userAgent && { userAgent }) })).newPage();
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  return page;
}

export const spaceRow = (page: Page, name: string) =>
  sidebarOf(page).locator(`[data-slot="space-row"][data-space-id="${name}"]`);

export async function enterSpace(page: Page, name: string) {
  await spaceRow(page, name).click({ timeout: 20_000 });
  await expect(tabs(page).first()).toBeVisible({ timeout: 20_000 });
}

export const tabs = (page: Page) => page.getByRole("tab");
export const front = (page: Page) => page.getByRole("tab", { selected: true });
export const notice = (page: Page) => page.locator('[data-slot="close-notice"]');
export const panes = (page: Page) => page.locator('[data-slot="pane"]:visible');
export const observing = (scope: Page | Locator) =>
  scope.getByRole("status").filter({ hasText: "Observing" });
export const input = (scope: Page | Locator) =>
  scope.getByRole("textbox", { name: "Terminal input" });
export const terminal = (scope: Page | Locator) =>
  scope.getByRole("region", { name: "Terminal screen" });
