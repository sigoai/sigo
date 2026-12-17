import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// Real `hc machine` target Spaces resumed via the Sigo workbench (SIGO-200).
// Runs only when both SIGO_TEST_MACHINE_SOCKET (isolated core socket configured with a Machine target) and SIGO_TEST_MACHINE (hc machine name)
// are explicitly set; skips with a clear reason if either is missing. Uses an isolated core and never touches the daily core.
// Remote directory defaults to /home/ubuntu (assuming a Linux target); adjust paths in these two tests if using a different layout.
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, coreRpc, evidenceDir, layoutRpc, readProbe } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { TOGGLE_SCRATCH_KEY } from "./scratch-chord.ts";

const socket = process.env.SIGO_TEST_MACHINE_SOCKET;
const machineName = process.env.SIGO_TEST_MACHINE;

let root: string | undefined;
let local: LocalEnvironment | undefined;
const restoreScenes: (() => Promise<unknown>)[] = [];

test.afterEach(async () => {
  await cleanUp(
    () => local?.dispose(),
    ...restoreScenes.splice(0).toReversed(),
    () => root && rmSync(root, { recursive: true, force: true }),
  );
  local = undefined;
  root = undefined;
});

/** Skip when either env var is missing; returns narrowed values inside tests. */
function requireEnvironment(): { socketPath: string; machine: string } {
  test.skip(
    !socket || !machineName,
    "需要 SIGO_TEST_MACHINE_SOCKET（带机器目标的隔离 core socket）和 SIGO_TEST_MACHINE（hc machine 名）。",
  );
  return { socketPath: socket!, machine: machineName! };
}

type Loose = Record<string, any>;

const rowNamed = (page: Page, name: string) =>
  page
    .locator('[data-slot="sidebar-spaces"]')
    .locator('[data-slot="space-row"]')
    .filter({ hasText: name });

async function machineDoc(socketPath: string, machine: string) {
  return (await layoutRpc(socketPath, "doc.get", { on: machine })).result as {
    version: number;
    value: Loose | null;
  };
}

/** Run a command directly on the Machine target (`machine.exec`) and return exit code and output. */
async function remoteExec(socketPath: string, machine: string, argv: string[], cwd?: string) {
  const reply = await coreRpc(socketPath, "machine.exec", {
    on: machine,
    argv,
    ...(cwd && { cwd }),
  });
  const result = reply.result as {
    code: number;
    stdout: string;
    stderr: string;
  };
  return {
    code: result.code,
    stdout: Buffer.from(result.stdout, "base64").toString("utf8"),
    stderr: Buffer.from(result.stderr, "base64").toString("utf8"),
  };
}

test("真实 hc machine：显示目标机布局、打开终端，并在目标机新建 Space", async ({ page }) => {
  const { socketPath, machine } = requireEnvironment();
  test.setTimeout(180_000);
  // Start an identifiable shell on the Machine target; save its address to clean up at the end.
  const opened = await coreRpc(socketPath, "terminal.run", {
    argv: ["/bin/sh", "-l"],
    on: machine,
    cwd: "/home/ubuntu",
    no_parent: true,
    no_notify: true,
    labels: { "sigo.accept": "200" },
  });
  const remoteAddress = (opened.result as { address: string }).address;
  const localAddress = remoteAddress.slice(remoteAddress.indexOf("/") + 1);
  const before = await machineDoc(socketPath, machine);
  const seedVersion = before.value ? before.version : 0;
  const seedValue = {
    spaces: [
      {
        id: "sp-sigo-200",
        name: "真机远端",
        folder: "/home/ubuntu",
        tabs: [
          {
            id: "tb-sigo-200",
            name: "真机标签",
            root: {
              id: "g-sigo-200",
              type: "row",
              children: [
                {
                  id: "p-sigo-200",
                  type: "block",
                  content: { terminal: localAddress },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  expect(
    (
      await layoutRpc(socketPath, "doc.set", {
        on: machine,
        version: seedVersion,
        value: seedValue,
      })
    ).result,
  ).toBeTruthy();
  // Isolated core may be left over from a previous run: clear local shared layout as well so we can assert this run writes only to the Machine target.
  const localBefore = (await layoutRpc(socketPath, "doc.get")).result as {
    version: number;
    value: Loose | null;
  };
  if (localBefore.value) {
    await layoutRpc(socketPath, "doc.set", {
      version: localBefore.version,
      value: { spaces: [] },
    });
  }

  root = mkdtempSync("/tmp/hbds-real-machine-");
  local = await startLocalEnvironment({ root, coreSocket: socketPath });
  await local.signIn(page);
  await page.goto(local.href);

  await expect(rowNamed(page, "真机远端")).toHaveCount(1);
  await expect(rowNamed(page, "真机远端").locator('[data-slot="space-machine"]')).toHaveText(
    machine,
  );
  const evidence = evidenceDir("SIGO-200");
  await page.screenshot({ path: `${evidence}/real-machine-space.png`, fullPage: true });

  // Open Space: tabs and terminals come from the Machine target layout; terminals connect via local core's machine/ prefix.
  await rowNamed(page, "真机远端").click();
  await expect(
    page.getByRole("region", { name: "Tab bar" }).getByRole("tab", { name: "真机标签" }),
  ).toBeVisible();
  await expect(page.locator('[data-slot="pane-card"]')).toContainText(/\d+×\d+/);
  await expect(page.locator('[data-slot="pane-card"]')).not.toContainText(
    "Could not open this terminal",
  );
  await page.screenshot({ path: `${evidence}/real-machine-terminal.png`, fullPage: true });

  // External rename on the Machine target side: Sigo updates after polling the Machine target's shared doc.
  const changedVersion = (await machineDoc(socketPath, machine)).version;
  await layoutRpc(socketPath, "doc.set", {
    on: machine,
    version: changedVersion,
    value: {
      spaces: [{ ...seedValue.spaces[0], name: "真机改名" }],
    },
  });
  await expect(rowNamed(page, "真机改名")).toBeVisible({ timeout: 15_000 });

  // Create a new Space on the Machine target: Machine target doc gains a Space while local core's shared layout stays empty.
  await rowNamed(page, "真机改名").click();
  await page.getByRole("button", { name: "New Space on this computer" }).click();
  await expect
    .poll(async () => (await machineDoc(socketPath, machine)).value?.spaces.length, {
      timeout: 15_000,
    })
    .toBe(2);
  const created = (await machineDoc(socketPath, machine)).value!.spaces.find(
    ({ id }: { id: string }) => id !== "sp-sigo-200",
  );
  expect(created.folder).toBe("/home/ubuntu");
  expect(created.tabs[0].root.children[0].content.terminal).toMatch(/^t[0-9a-z]+$/);
  const localDoc = (await layoutRpc(socketPath, "doc.get")).result as { value: Loose | null };
  expect(localDoc.value?.spaces ?? []).toEqual([]);
  await page.screenshot({ path: `${evidence}/real-machine-create.png`, fullPage: true });

  // Clean up terminals and layout created on the Machine target to avoid leaving test artifacts; skip when preserving for rodeo/Herdr inspection.
  if (process.env.SIGO_KEEP_MACHINE) return;
  const createdAddress = created.tabs[0].root.children[0].content.terminal as string;
  await coreRpc(socketPath, "terminal.kill", { terminal: `${machine}/${createdAddress}` });
  await coreRpc(socketPath, "terminal.rm", { terminal: `${machine}/${createdAddress}` });
  await coreRpc(socketPath, "terminal.kill", { terminal: remoteAddress });
  await coreRpc(socketPath, "terminal.rm", { terminal: remoteAddress });
  const current = await machineDoc(socketPath, machine);
  if (current.value) {
    await layoutRpc(socketPath, "doc.set", {
      on: machine,
      version: current.version,
      value: { spaces: [] },
    });
  }
  const localAfter = (await layoutRpc(socketPath, "doc.get")).result as {
    version: number;
    value: Loose | null;
  };
  if (localAfter.value) {
    await layoutRpc(socketPath, "doc.set", {
      version: localAfter.version,
      value: { spaces: [] },
    });
  }
});

test("真实 hc machine：远端仓库的检出查询和新建工作树都落在目标机", async ({ page }) => {
  const { socketPath, machine } = requireEnvironment();
  test.setTimeout(180_000);
  const stamp = `${Date.now()}`;
  const repo = `/home/ubuntu/sigo-200-${stamp}`;
  const worktrees = `${repo}.worktrees`;
  const terminalAddresses: string[] = [];
  try {
    expect(
      (await remoteExec(socketPath, machine, ["git", "init", "-q", "-b", "main", repo])).code,
    ).toBe(0);
    const opened = await coreRpc(socketPath, "terminal.run", {
      argv: ["/bin/sh", "-l"],
      on: machine,
      cwd: repo,
      no_parent: true,
      no_notify: true,
      labels: { "sigo.accept": "200" },
    });
    const remoteAddress = (opened.result as { address: string }).address;
    const localAddress = remoteAddress.slice(remoteAddress.indexOf("/") + 1);
    terminalAddresses.push(remoteAddress);
    expect(
      (
        await remoteExec(
          socketPath,
          machine,
          [
            "git",
            "-c",
            "user.name=Sigo",
            "-c",
            "user.email=sigo@example.com",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "first",
          ],
          repo,
        )
      ).code,
    ).toBe(0);

    const before = await machineDoc(socketPath, machine);
    expect(
      (
        await layoutRpc(socketPath, "doc.set", {
          on: machine,
          version: before.value ? before.version : 0,
          value: {
            spaces: [
              {
                id: "sp-repo",
                name: "仓库测试",
                folder: repo,
                tabs: [
                  {
                    id: "tb-repo",
                    name: "仓库标签",
                    root: {
                      id: "g-repo",
                      type: "row",
                      children: [
                        { id: "p-repo", type: "block", content: { terminal: localAddress } },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toBeTruthy();
    const localBefore = (await layoutRpc(socketPath, "doc.get")).result as {
      version: number;
      value: Loose | null;
    };
    if (localBefore.value) {
      await layoutRpc(socketPath, "doc.set", {
        version: localBefore.version,
        value: { spaces: [] },
      });
    }

    root = mkdtempSync("/tmp/hbds-real-worktree-");
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.goto(local.href);

    // Sidebar branch comes from git inspection on the Machine target, not a same-named local directory.
    await expect(rowNamed(page, "仓库测试")).toHaveAttribute("data-branch", "main", {
      timeout: 15_000,
    });
    await rowNamed(page, "仓库测试").click();
    await page.getByRole("button", { name: "Open or create worktree" }).click();
    await expect(
      page.locator(`[data-slot="worktree-choice"][data-worktree-path="${repo}"]`),
    ).toBeVisible();
    await page.getByRole("button", { name: "New worktree" }).click();
    await page.getByLabel("Worktree name").fill("sigo-200");
    await page.getByLabel("Branch").fill("sigo-200");
    await page.getByRole("button", { name: "Create and open" }).click();

    const target = `${worktrees}/sigo-200`;
    await expect
      .poll(
        async () =>
          (await machineDoc(socketPath, machine)).value?.spaces.some(
            ({ folder }: { folder?: string }) => folder === target,
          ) ?? false,
        { timeout: 20_000 },
      )
      .toBe(true);
    const created = (await machineDoc(socketPath, machine)).value!.spaces.find(
      ({ folder }: { folder?: string }) => folder === target,
    );
    const createdAddress = created.tabs[0].root.children[0].content.terminal as string;
    terminalAddresses.push(`${machine}/${createdAddress}`);
    const listing = await remoteExec(
      socketPath,
      machine,
      ["git", "worktree", "list", "--porcelain"],
      repo,
    );
    expect(listing.stdout).toContain(target);
    const localAfter = (await layoutRpc(socketPath, "doc.get")).result as { value: Loose | null };
    expect(localAfter.value?.spaces ?? []).toEqual([]);
    await page.screenshot({
      path: `${evidenceDir("SIGO-200")}/real-machine-worktree.png`,
      fullPage: true,
    });
  } finally {
    for (const address of terminalAddresses) {
      await coreRpc(socketPath, "terminal.kill", { terminal: address });
      await coreRpc(socketPath, "terminal.rm", { terminal: address });
    }
    const current = await machineDoc(socketPath, machine);
    if (current.value) {
      await layoutRpc(socketPath, "doc.set", {
        on: machine,
        version: current.version,
        value: { spaces: [] },
      });
    }
    const localAfter = (await layoutRpc(socketPath, "doc.get")).result as {
      version: number;
      value: Loose | null;
    };
    if (localAfter.value) {
      await layoutRpc(socketPath, "doc.set", {
        version: localAfter.version,
        value: { spaces: [] },
      });
    }
    await remoteExec(socketPath, machine, ["rm", "-rf", worktrees]);
    await remoteExec(socketPath, machine, ["rm", "-rf", repo]);
  }
});

test("同机隔离的真实 hc machine 在同名布局之间交接选中项和首键", async ({ page }, info) => {
  const { socketPath, machine } = requireEnvironment();
  const machineRoot = process.env.SIGO_TEST_MACHINE_CWD;
  test.skip(!machineRoot, "需要同机隔离 machine 的临时目录");
  root = mkdtempSync("/tmp/sigo-machine-scene-");
  const probe = fileURLToPath(
    new URL("../../docs/prototypes/dual-viewer/probe.py", import.meta.url),
  );
  const sockets = [join(root, "source.sock"), join(root, "target.sock")];
  const directory = (await coreRpc(socketPath, "terminal.list")).result as {
    machines: { id: string; name: string }[];
  };
  const targetCoreId = directory.machines.find(({ name }) => name === machine)?.id;
  if (!targetCoreId) throw new Error("隔离 core 目录缺少目标机器");
  let targetAddress = "";
  for (const [index, monitor] of sockets.entries()) {
    const on = index ? { on: machine } : {};
    const cwd = index ? machineRoot! : root;
    const terminal = (
      await coreRpc(socketPath, "terminal.run", {
        ...on,
        cwd,
        argv: ["python3", "-u", probe, monitor, "scene", String(index)],
        no_notify: true,
        no_parent: true,
      })
    ).result as { address: string };
    if (index) targetAddress = terminal.address.split("/").at(-1)!;
    restoreScenes.push(() => coreRpc(socketPath, "terminal.rm", { terminal: terminal.address }));
    restoreScenes.push(() => coreRpc(socketPath, "terminal.kill", { terminal: terminal.address }));
    const document = (await layoutRpc(socketPath, "doc.get", on)).result as {
      version: number;
      value: unknown;
    };
    const name = index ? "目标机器" : "来源机器";
    expect(
      (
        await layoutRpc(socketPath, "doc.set", {
          ...on,
          version: document.version,
          value: {
            spaces: [
              {
                id: "same",
                name,
                folder: cwd,
                tabs: [
                  {
                    id: "same-tab",
                    name,
                    root: {
                      id: "same-pane",
                      type: "block",
                      content: { terminal: terminal.address.split("/").at(-1) },
                    },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toBeTruthy();
    restoreScenes.push(() =>
      layoutRpc(socketPath, "doc.set", {
        ...on,
        version: document.version + 1,
        value: document.value ?? { spaces: [] },
      }),
    );
  }
  local = await startLocalEnvironment({ root, coreSocket: socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const source = rowNamed(page, "来源机器"),
    target = rowNamed(page, "目标机器");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeVisible();
  const before = await readProbe(sockets[1]!);
  await page.getByRole("region", { name: "Terminal screen" }).click();
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  await expect.poll(async () => (await readProbe(sockets[0]!)).grid).not.toEqual(before.grid);
  // Both machines share one Host daemon; the target opens its terminal subscription over the existing Worker channel.
  await page.evaluate(
    ({ coreId, address }) => {
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (
        data,
        options?: Transferable[] | StructuredSerializeOptions,
      ) {
        if (data?.kind === "subscribe" && data.coreId === coreId && data.address === address) {
          Worker.prototype.postMessage = original;
          Reflect.set(window, "resumeMachineScreen", () =>
            Reflect.apply(original, this, [data, options]),
          );
          return;
        }
        Reflect.apply(original, this, [data, options]);
      };
    },
    { coreId: targetCoreId, address: targetAddress },
  );
  await target.click();
  await expect
    .poll(() => page.evaluate(() => typeof Reflect.get(window, "resumeMachineScreen")))
    .toBe("function");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("tab", { name: "来源机器" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("status").filter({ hasText: "Opening…" }).first()).toBeVisible();
  await page.keyboard.press("x");
  expect((await readProbe(sockets[1]!)).grid).toEqual(before.grid);
  await page.evaluate(() => Reflect.get(window, "resumeMachineScreen")());
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("tab", { name: "目标机器" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  await page.keyboard.press("y");
  await expect.poll(async () => (await readProbe(sockets[1]!)).keys).toBe("79");
  const after = await readProbe(sockets[1]!);
  expect(after.grid).not.toEqual(before.grid);
  expect((await readProbe(sockets[0]!)).keys).toBe("");
  const report = {
    targetCoreId,
    targetAddress,
    before,
    after,
    source: await readProbe(sockets[0]!),
  };
  writeFileSync(info.outputPath("machine-pty.json"), JSON.stringify(report, null, 2));
});

test("real hc machine: summoning Scratch from a remote pane runs a sigo.scratch shell at the remote Git root (SIGO-606)", async ({
  page,
}) => {
  const { socketPath, machine } = requireEnvironment();
  test.setTimeout(180_000);
  const stamp = `${Date.now()}`;
  const repo = `/home/ubuntu/sigo-scratch-606-${stamp}`;
  const nested = `${repo}/packages/app`;
  const terminalAddresses: string[] = [];
  try {
    expect(
      (await remoteExec(socketPath, machine, ["git", "init", "-q", "-b", "main", repo])).code,
    ).toBe(0);
    expect((await remoteExec(socketPath, machine, ["mkdir", "-p", nested])).code).toBe(0);
    const opened = await coreRpc(socketPath, "terminal.run", {
      argv: ["/bin/sh", "-l"],
      on: machine,
      cwd: nested,
      no_parent: true,
      no_notify: true,
      labels: { "sigo.accept": "606" },
    });
    const remoteAddress = (opened.result as { address: string }).address;
    const localAddress = remoteAddress.slice(remoteAddress.indexOf("/") + 1);
    terminalAddresses.push(remoteAddress);

    const before = await machineDoc(socketPath, machine);
    expect(
      (
        await layoutRpc(socketPath, "doc.set", {
          on: machine,
          version: before.value ? before.version : 0,
          value: {
            spaces: [
              {
                id: "sp-scratch-606",
                name: "Remote Scratch",
                folder: repo,
                tabs: [
                  {
                    id: "tb-scratch-606",
                    name: "Remote Tab",
                    root: {
                      id: "p-scratch-606",
                      type: "block",
                      content: { terminal: localAddress },
                    },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toBeTruthy();

    const localBefore = (await layoutRpc(socketPath, "doc.get")).result as {
      version: number;
      value: Loose | null;
    };
    if (localBefore.value) {
      await layoutRpc(socketPath, "doc.set", {
        version: localBefore.version,
        value: { spaces: [] },
      });
    }

    root = mkdtempSync("/tmp/sigo-real-machine-scratch-");
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.goto(local.href);

    await rowNamed(page, "Remote Scratch").click();
    const remotePane = page.locator('[data-layout-pane="p-scratch-606"]');
    await expect(remotePane).toBeVisible({ timeout: 15_000 });
    await remotePane.click();
    await expect(remotePane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();

    await page.keyboard.press(TOGGLE_SCRATCH_KEY);
    const scratchSheet = page.locator("[data-scratch-sheet]");
    await expect(scratchSheet).toBeVisible({ timeout: 15_000 });
    await expect(
      scratchSheet.getByRole("heading", { name: `Scratch · sigo-scratch-606-${stamp}` }),
    ).toBeVisible();

    const scratchLocalAddress = await scratchSheet.getAttribute("data-scratch-address");
    expect(scratchLocalAddress).toBeTruthy();
    if (!scratchLocalAddress) throw new Error("Missing remote Scratch address");
    const scratchRemoteAddress = `${machine}/${scratchLocalAddress}`;
    terminalAddresses.push(scratchRemoteAddress);

    // Verify core created a `sigo.scratch` terminal on the remote machine target, not on local core.
    const listed = (await coreRpc(socketPath, "terminal.list", { all: true })).result as {
      terminals: Array<{ address: string; labels?: Record<string, string> }>;
    };
    const remoteScratch = listed.terminals.find((t) => t.address === scratchRemoteAddress);
    expect(remoteScratch?.labels?.["sigo.scratch"]).toBe(repo);
    expect(
      listed.terminals.some((t) => !t.address.includes("/") && Boolean(t.labels?.["sigo.scratch"])),
    ).toBe(false);

    // Confirm commands execute inside the remote Git root on the target machine.
    await expect(scratchSheet.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await page.keyboard.type('echo "REMOTE_SCRATCH""_606=$(pwd)"');
    await page.keyboard.press("Enter");
    await expect
      .poll(
        async () => {
          const reply = await coreRpc(socketPath, "terminal.read", {
            terminal: scratchRemoteAddress,
            lines: 50,
          });
          return (reply.result as { text: string }).text;
        },
        { timeout: 15_000 },
      )
      .toContain(`REMOTE_SCRATCH_606=${repo}`);
  } finally {
    for (const address of terminalAddresses) {
      // Best-effort cleanup of test terminals that may already have exited or been removed.
      await coreRpc(socketPath, "terminal.kill", { terminal: address }).catch(() => undefined);
      await coreRpc(socketPath, "terminal.rm", { terminal: address }).catch(() => undefined);
    }
    const current = await machineDoc(socketPath, machine);
    if (current.value) {
      await layoutRpc(socketPath, "doc.set", {
        on: machine,
        version: current.version,
        value: { spaces: [] },
      });
    }
    await remoteExec(socketPath, machine, ["rm", "-rf", repo]);
  }
});
