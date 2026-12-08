import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Tab labels match herdr-app: use explicit name if set; otherwise follow the primary pane (first agent pane,
// or first pane if none): show the agent name when an agent has no informative title, or the program name for a
// normal terminal (shells show the shell's own name).
test("没起名的标签按主窗格显示程序名，起过名的显示名字", async ({ page }) => {
  // Fixture supplies argv and agent status; real core runs `python3 probe.py`, shown as Python per herdr-app's program map.
  const real = !!process.env.SIGO_TEST_HC;
  const root = mkdtempSync("/tmp/sigo-tab-label-");
  const core = await startCore(join(root, "core"), "tab-label", undefined, {
    agent: { state: "idle", createdMs: 1, statusMs: 1, turn: 0 },
    extraTerminals: [
      { name: "shell", argv: ["/bin/zsh", "-l"] },
      { name: "editor", argv: ["vim", "notes.md"] },
    ],
  });
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    const [shell, editor] = core.extraAddresses;
    if (!shell || !editor) throw new Error("夹具缺少额外终端");
    const pane = (id: string, terminal: string) => ({
      id,
      type: "block",
      content: { terminal },
    });
    const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
    const written = await layoutRpc(core.socketPath, "doc.set", {
      version,
      value: {
        spaces: [
          {
            id: "label-space",
            name: "标签名验收",
            folder: "",
            tabs: [
              { id: "label-shell", root: pane("p-shell", shell) },
              {
                id: "label-agent",
                name: "",
                root: {
                  id: "label-row",
                  type: "row",
                  children: [pane("p-editor", editor), pane("p-agent", "t7")],
                },
              },
              { id: "label-named", name: "开发", root: pane("p-named", editor) },
            ],
          },
        ],
      },
    });
    expect(written.result).toEqual({ version: version + 1 });

    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    const tabs = page.getByRole("tablist");
    await expect(tabs.getByRole("tab")).toHaveText(
      real ? ["Python", "Python", "开发"] : ["zsh", "fixture", "开发"],
    );
    await expect(tabs.getByText(/^Tab \d+$/)).toHaveCount(0);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
