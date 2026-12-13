// Worktree entry helpers: dialog axe audit, git repository fixtures, and layout seeding.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";

export const hc = process.env.SIGO_TEST_HC;

// Worktree dialog accessibility: run axe (WCAG 2.x A/AA) on the dialog and check violations only within this scope.
export const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

export type AxeViolation = { id: string; nodes: { target: unknown[] }[] };

export async function dialogViolations(page: Page): Promise<AxeViolation[]> {
  // Workbench page has a CSP that blocks inline scripts; evaluate via runtime execution.
  await page.evaluate(axeSource);
  return page.evaluate(async (tags) => {
    const { axe } = window as unknown as {
      axe: {
        run: (context: string, options: unknown) => Promise<{ violations: AxeViolation[] }>;
      };
    };
    const result = await axe.run('[data-slot="dialog-content"]', {
      runOnly: { type: "tag", values: tags },
    });
    return result.violations;
  }, AXE_TAGS);
}

export type Git = (cwd: string, ...args: string[]) => string;

export function gitRunner(root: string): Git {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  return (cwd, ...args) => execFileSync("git", args, { env, cwd, encoding: "utf8", stdio: "pipe" });
}

/** Main checkout `<root>/sigo` with a linked Worktree `sigo-feat` (feat/x) and a `sigo-idle` without a Space. */
export function repository(root: string, git: Git) {
  const repo = join(root, "sigo");
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", join(root, "sigo-feat"));
  git(repo, "worktree", "add", "-q", "-b", "idle", join(root, "sigo-idle"));
  return {
    repo,
    feat: join(root, "sigo-feat"),
    idle: join(root, "sigo-idle"),
    target: (name: string) => join(root, "sigo.worktrees", name),
  };
}

/** One Space; when given multiple terminals, each gets one Tab with the first Tab named Main. */
export function space(
  id: string,
  name: string,
  terminals: string | readonly string[],
  folder: string,
) {
  const list = typeof terminals === "string" ? [terminals] : terminals;
  return {
    id,
    name,
    folder,
    tabs: list.map((terminal, index) => ({
      id: `tb-${id}-${index}`,
      name: index === 0 ? "Main" : `Tab ${index + 1}`,
      root: {
        type: "row",
        id: `tb-${id}-${index}`,
        children: [{ id: `p-${id}-${index}`, type: "block", content: { terminal } }],
      },
    })),
  };
}

export async function writeSpaces(socket: string, spaces: object[]) {
  const reply = await layoutRpc(socket, "doc.set", { version: 0, value: { spaces } });
  expect(reply.result).toEqual({ version: 1 });
}

export async function readSpaces(socket: string) {
  return (
    (await layoutRpc(socket, "doc.get")).result as {
      value: {
        spaces: { id: string; folder?: string; tabs: { id: string; root: unknown }[] }[];
      };
    }
  ).value.spaces;
}

export function coreCliEnv(root: string, socket: string) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
}

/** Verify terminal count and cwd in real core mode; fixture mode uses `core.runs`. */
export function terminalCount(root: string, socket: string): number {
  return (
    JSON.parse(
      execFileSync(hc!, ["ls", "--json"], {
        env: coreCliEnv(root, socket),
        cwd: root,
        encoding: "utf8",
      }),
    ) as { terminals: unknown[] }
  ).terminals.length;
}

export function terminalFacts(root: string, socket: string, address: string) {
  return JSON.parse(
    execFileSync(hc!, ["get", address, "--json"], {
      env: coreCliEnv(root, socket),
      cwd: root,
      encoding: "utf8",
    }),
  ) as { state: string; cwd?: string; labels?: Record<string, string> };
}

export const groupOf = (page: Page) => page.locator('[data-slot="computer-spaces"]');
export const rows = (page: Page) => page.locator('[data-slot="space-row"]');
export const row = (page: Page, id: string) =>
  page.locator(`[data-slot="space-row"][data-space-id="${id}"]`);

/** Open the Worktree entry from the group header. */
export async function openWorktrees(page: Page) {
  await groupOf(page).getByRole("button", { name: "Open or create worktree" }).click();
  return page.getByRole("dialog", { name: "Worktrees" });
}

/** A checkout button in the dialog (by path). */
export const choice = (dialog: ReturnType<Page["getByRole"]>, path: string) =>
  dialog.locator(`[data-slot="worktree-choice"][data-worktree-path="${path}"]`);

export const createMenuButton = (page: Page) =>
  page.getByRole("button", { name: "Create", exact: true });

export async function openHeaderWorktree(page: Page, action: "New worktree" | "Open worktree") {
  await createMenuButton(page).focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  const item = menu.getByRole("menuitem", { name: action });
  await expect(item).not.toContainText("Checking Git");
  await expect(item).toBeEnabled();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Open worktree" })).toBeFocused();
  if (action === "New worktree") await page.keyboard.press("ArrowUp");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  return page.getByRole("dialog", { name: action });
}
