import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isProtoTestBackend } from "./proto-backend/index.ts";

const hc = process.env.SIGO_TEST_HC;

test.setTimeout(120_000);

function gitExec(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
    stdio: "pipe",
  });
}

test("proto worktree, scratch, agent availability, and local agent limits work end-to-end in Browser + Helper lanes against real hc", async ({
  page,
}) => {
  test.skip(!hc || !isProtoTestBackend(), "Requires real isolated hc (SIGO_TEST_HC).");

  const root = realpathSync(mkdtempSync("/tmp/sigo-proto-wt-"));
  const repo = join(root, "demo");
  gitExec(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, "README.md"), "sigo\n");
  const nested = join(repo, "nested", "dir");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "note.txt"), "ok\n");
  gitExec(repo, "add", ".");
  gitExec(repo, "commit", "-q", "-m", "init");

  const idleWt = join(root, "demo.worktrees", "idle-wt");
  gitExec(repo, "worktree", "add", "-q", "-b", "idle-branch", idleWt);

  // Install a post-checkout hook after fixture setup to verify EnterWorktree never runs it.
  const sentinel = join(root, "hook-ran");
  const hook = join(repo, ".git", "hooks", "post-checkout");
  writeFileSync(hook, `#!/bin/sh\ntouch '${sentinel}'\n`);
  chmodSync(hook, 0o755);

  const coreRoot = join(root, "core");
  const core = await startCore(coreRoot, "main-shell", undefined, {
    probeCwd: nested,
  });

  // Seed a local Claude Code limits file in the isolated core's HOME.
  const limitsDir = join(coreRoot, ".sigo", "agent-limits");
  mkdirSync(limitsDir, { recursive: true });
  writeFileSync(
    join(limitsDir, "claude-code.json"),
    `1700000100\n{"rate_limits":{"five_hour":{"used_percentage":42,"resets_at":2000000000}}}\n`,
  );

  let local: LocalEnvironment | undefined;
  try {
    const listed = (await coreRpc(core.socketPath, "terminal.list", { all: true })).result as {
      terminals: { address: string; name?: string }[];
    };
    const mainTerm = listed.terminals.find((t) => t.name === "main-shell") ?? listed.terminals[0];
    expect(mainTerm?.address).toBeTruthy();

    await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-main",
            name: "demo",
            folder: repo,
            tabs: [
              {
                id: "tb-main",
                name: "Main",
                root: {
                  id: "tb-main",
                  type: "row",
                  children: [
                    { id: "p-main", type: "block", content: { terminal: mainTerm!.address } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });

    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const owner = await local.owner();
    const terminalsReply = await owner("/api/terminals");
    expect(terminalsReply.status).toBe(200);
    const terminalsBody = (await terminalsReply.json()) as {
      environmentId: string;
      cores: { coreId: string }[];
    };
    const coreId = terminalsBody.cores[0]!.coreId;
    const environmentId = terminalsBody.environmentId;

    // 1. Helper lane: Worktree catalog & branch intent preview over Protobuf Unix socket mux.
    const catalogRes = await owner("/api/worktrees/catalog", { coreId, spaceId: "sp-main" });
    expect(catalogRes.status).toBe(200);
    const catalog = (await catalogRes.json()) as {
      kind: string;
      source: { commonDir: string; checkout: string };
      checkouts: { path: string }[];
    };
    expect(catalog.kind).toBe("repository");
    expect(catalog.checkouts).toHaveLength(2);

    const previewRes = await owner("/api/worktrees/catalog", {
      coreId,
      spaceId: "sp-main",
      source: catalog.source,
      branch: "feat/proto-843",
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      intent?: { kind: string; path?: string };
    };
    expect(preview.intent?.kind).toBe("new-branch");

    // 2. Helper lane: EnterWorktree creating a new branch worktree without triggering post-checkout hook.
    const enterRes = await owner("/api/worktrees/enter", {
      coreId,
      spaceId: "sp-main",
      source: catalog.source,
      choice: {
        kind: "branch",
        branch: "feat/proto-843",
        expected: { kind: "new-branch", path: preview.intent!.path! },
      },
    });
    expect(enterRes.status).toBe(200);
    expect(existsSync(join(preview.intent!.path!, "README.md"))).toBe(true);
    expect(existsSync(sentinel)).toBe(false);

    // 3. Helper lane: Agent availability and local Agent limits (zero Runtime wakeup).
    const availRes = await owner("/api/layout/agent-availability", { coreId });
    expect(availRes.status).toBe(200);
    const avail = (await availRes.json()) as Record<string, string>;
    expect(["available", "missing"]).toContain(avail.claude);
    expect(["available", "missing"]).toContain(avail.codex);
    expect(["available", "missing"]).toContain(avail.opencode);
    expect(["available", "missing"]).toContain(avail.antigravity);

    const limitsRes = await owner("/api/agents/limits", {
      coreId,
      agents: ["claude-code", "codex"],
    });
    expect(limitsRes.status).toBe(200);
    const limits = (await limitsRes.json()) as {
      "claude-code"?: { state: string; windows?: { kind: string; usedPercent: number }[] };
    };
    expect(limits["claude-code"]?.state).toBe("reported");
    expect(limits["claude-code"]?.windows?.[0]).toMatchObject({
      kind: "session",
      usedPercent: 42,
    });

    // 4. Helper lane: Scratch summon (terminal, outside_root rejection) & remove.
    const outsideRes = await owner("/api/scratch/summon", {
      target: { kind: "file", environmentId, coreId, path: "/etc/hosts" },
    });
    expect(outsideRes.status).toBe(403);

    const summonRes = await owner("/api/scratch/summon", {
      target: {
        kind: "terminal",
        reference: { environmentId, coreId, terminalId: mainTerm!.address },
      },
    });
    expect(summonRes.status).toBe(200);
    const summoned = (await summonRes.json()) as {
      reference: { environmentId: string; coreId: string; terminalId: string };
      root: string;
      name: string;
    };
    expect(summoned.root).toBe(repo);
    expect(summoned.name).toBe("demo");

    const removeRes = await owner("/api/scratch/remove", { reference: summoned.reference });
    expect(removeRes.status).toBe(200);

    // 5. Real Chromium Browser lane: Worktree entry dialog, Agent create menu, and Scratch sheet over loopback mux!
    await local.signIn(page);
    await page.goto(local.href);

    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const demoRow = sidebar.locator('[data-slot="space-row"]').filter({ hasText: "demo" });
    await expect(demoRow).toHaveAttribute("data-branch", "main", { timeout: 20_000 });
    await expect(demoRow.locator('[data-slot="space-branch"]')).toHaveCount(0);

    // Open Create menu -> verifies proto `/api/layout/agent-availability` in real browser,
    // then choose "Open worktree..." -> verifies proto `/api/worktrees/catalog` and `/api/worktrees/enter`.
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const agentGroup = page.getByRole("group", { name: "Start an agent" });
    await expect(agentGroup).toBeVisible({ timeout: 10_000 });
    await expect(agentGroup.getByRole("menuitem", { name: /Claude Code/ })).toBeVisible();

    await page.getByRole("menuitem", { name: "Open worktree..." }).click();
    const wtDialog = page.getByRole("dialog");
    await expect(wtDialog).toBeVisible({ timeout: 10_000 });
    const filter = wtDialog.getByRole("combobox", { name: "Filter worktrees" });
    await expect(filter).toBeFocused();
    await filter.fill("idle");
    await expect(wtDialog.getByRole("option")).toContainText(idleWt, { timeout: 10_000 });
    await filter.press("Enter");
    await expect(wtDialog).toHaveCount(0, { timeout: 20_000 });

    // Verify idle-wt Space was created in herdr-app via EnterWorktree!
    const afterLayout = (await layoutRpc(core.socketPath, "doc.get")).result as {
      value?: { spaces?: { folder?: string }[] };
    };
    expect(afterLayout.value?.spaces?.some((sp) => sp.folder === idleWt)).toBe(true);

    // Open Scratch from the tab Create menu -> verifies proto `/api/scratch/summon` in real browser.
    const createButton = page.locator(".workbench-tabs").getByRole("button", { name: "Create" });
    await expect(createButton).toBeEnabled({ timeout: 10_000 });
    await createButton.click();
    const openScratch = page.getByRole("menuitem", { name: "New Scratch Terminal" });
    await expect(openScratch).toBeEnabled({ timeout: 10_000 });
    await openScratch.click();
    const scratchSheet = page.locator("[data-scratch-sheet]");
    await expect(scratchSheet).toBeVisible({ timeout: 15_000 });
    await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        await core.stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
