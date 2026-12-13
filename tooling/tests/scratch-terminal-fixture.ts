// Scratch terminal acceptance helpers shared by main-path and root-following specs.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { coreRpc } from "./core-fixture.ts";

const screenReplySchema = z.object({ text: z.string() });
export const listReplySchema = z.object({
  terminals: z.array(z.object({ address: z.string(), name: z.string().nullable().optional() })),
});

export function addLinkedWorktree(repoDir: string, worktreeDir: string, branch: string): string {
  execFileSync("git", ["worktree", "add", "-b", branch, worktreeDir], {
    cwd: repoDir,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo Fixture",
      GIT_AUTHOR_EMAIL: "fixture@sigo.local",
      GIT_COMMITTER_NAME: "Sigo Fixture",
      GIT_COMMITTER_EMAIL: "fixture@sigo.local",
    },
  });
  return realpathSync(worktreeDir);
}

export async function readCoreScreen(
  socketPath: string,
  address: string,
  lines = 80,
): Promise<string> {
  const reply = await coreRpc(socketPath, "terminal.read", { terminal: address, lines });
  return screenReplySchema.parse(reply.result).text;
}

export async function openCommandPalette(page: Page) {
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  await sidebar.getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  return palette;
}
