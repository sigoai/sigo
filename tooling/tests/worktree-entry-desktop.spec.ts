// Desktop-only worktree entry: opening an existing checkout from the header Create menu.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { evidenceDir, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import {
  gitRunner,
  hc,
  openHeaderWorktree,
  readSpaces,
  repository,
  row,
  space,
  terminalCount,
  terminalFacts,
  writeSpaces,
} from "./worktree-entry-fixture.ts";

test("Desktop opens a worktree from the header Create menu @desktop", async () => {
  test.skip(
    !hc || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires Electron and an isolated real core.",
  );
  test.setTimeout(90_000);
  const root = realpathSync(mkdtempSync("/tmp/scwd-"));
  const git = gitRunner(root);
  const repo = repository(root, git);
  const coreRoot = join(root, "core");
  const socket = join(coreRoot, "herdr-core", "default.sock");
  const core = await startCore(coreRoot, "desktop-worktree", socket, {
    extraTerminals: [{ name: "main-shell", cwd: repo.repo }],
  });
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const [main] = core.extraAddresses;
    expect(main).toBeTruthy();
    await writeSpaces(socket, [space("sp-main", "sigo", main!, repo.repo)]);
    const before = terminalCount(root, socket);
    app = await launchDesktop(coreRoot, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await expect(row(page, "sp-main")).toHaveAttribute("aria-pressed", "true");
    const dialog = await openHeaderWorktree(page, "Open worktree");
    const filter = dialog.getByRole("combobox", { name: "Filter worktrees" });
    await expect(filter).toBeFocused();
    await filter.fill("idle");
    await expect(dialog.getByRole("option")).toContainText(repo.idle);
    await filter.press("Enter");
    await expect(dialog).toHaveCount(0);
    const idleSpace = (await readSpaces(socket)).find(({ folder }) => folder === repo.idle);
    expect(idleSpace?.tabs).toHaveLength(1);
    await expect(row(page, idleSpace!.id)).toHaveAttribute("aria-pressed", "true");
    expect(terminalCount(root, socket)).toBe(before + 1);
    const address = JSON.stringify(idleSpace?.tabs).match(/"terminal":"([^"]+)"/)?.[1];
    expect(terminalFacts(root, socket, address!)).toMatchObject({ cwd: repo.idle, state: "live" });
    await page.screenshot({ path: join(evidenceDir("SIGO-443"), "compact-desktop-opened.png") });
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
