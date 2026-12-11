// Create terminal (ADR-0008, SIGO-111) against a real core: connect to an isolated core (temporary HOME/XDG, explicit HC_SOCKET),
// verify the new terminal's cwd, process, labels, login shell PATH, and reclamation of the newly opened terminal if layout write fails.
// Skipped when SIGO_TEST_HC is unset. Branch logic for placement, conflict replay, and worktree validation is in apps/host-daemon/test/create-terminal*.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";

import { expect, test } from "@playwright/test";

import { coreTerminalLauncher } from "../../apps/host-daemon/src/workbench.ts";
import { CoreSessions } from "../../contexts/environment/src/server.ts";
import type { LayoutEdit, LayoutIntent } from "../../contexts/layout/src/contract.ts";
import { layoutEditSchema, layoutIds } from "../../contexts/layout/src/contract.ts";
import { createTerminal, type CoreDocuments } from "../../contexts/layout/src/server.ts";
import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";

const hc = process.env.SIGO_TEST_HC;

const seed = {
  spaces: [
    {
      id: "sp-a",
      name: "sigo",
      folder: "",
      tabs: [
        {
          id: "tb-1",
          name: "收尾",
          root: {
            id: "tb-1",
            type: "row",
            children: [{ id: "p-1", type: "block", content: { terminal: "t7" } }],
          },
        },
      ],
    },
  ],
  futureLayout: { keep: true },
};

type CreateEdit = LayoutEdit & { intent: Extract<LayoutIntent, { kind: "create-terminal" }> };

function create(
  version: number,
  intent: Omit<CreateEdit["intent"], "kind" | "id"> & { id?: string },
) {
  // Parse through the production schema, matching the request body received by the Environment.
  const edit = layoutEditSchema.parse({
    coreId: "core",
    version,
    intent: { kind: "create-terminal", id: crypto.randomUUID(), ...intent },
  });
  if (edit.intent.kind !== "create-terminal") throw new Error("not create-terminal");
  return { ...edit, intent: edit.intent };
}

test("真实 core：新终端的 cwd、进程和 labels 落在 core 里，命令跑在登录 shell 的 PATH 下；写布局失败的终端被收回", async () => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  const root = realpathSync(mkdtempSync("/tmp/hb-create-hc-"));
  const home = join(root, basename(root));
  const core = await startCore(home, "create-probe");
  const hcEnv = {
    PATH: process.env.PATH,
    HOME: home,
    HC_SESSION: basename(home),
    HC_SOCKET: core.socketPath,
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
  };
  const run = (...args: string[]) =>
    execFileSync(hc!, args, { env: hcEnv, cwd: home, encoding: "utf8", timeout: 10_000 });
  try {
    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed })).result,
    ).toEqual({ version: 1 });
    const [session] = await new CoreSessions([core.socketPath]).list(AbortSignal.timeout(10_000));
    if (!session) throw new Error("core unavailable");
    const shell = userInfo().shell || "/bin/sh";
    const launcher = coreTerminalLauncher(
      session,
      undefined,
      session.coreId,
      AbortSignal.timeout(20_000),
      home,
    );
    const out = join(home, "path.txt");
    const edit = create(1, {
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "command", command: `printf %s "$PATH" > ${out}; sleep 30` },
      worktree: null,
      name: "SIGO-23 实现",
    });
    const result = await createTerminal(
      session.documents(AbortSignal.timeout(10_000)),
      launcher,
      shell,
      edit,
    );
    expect(result).toMatchObject({ kind: "settled", obsolete: false });
    const { value } = await layoutRpc(core.socketPath, "doc.get").then(({ result }) => result);
    const address = value.spaces[0].tabs[1].root.children[0].content.terminal as string;

    const facts = JSON.parse(run("get", address, "--json"));
    expect(facts).toMatchObject({
      state: "live",
      cwd: home,
      argv: [shell, "-l", "-c", `printf %s "$PATH" > ${out}; sleep 30`],
      labels: {
        "herdr.space": "sp-a",
        "herdr.tab": layoutIds(edit.intent).tabId,
        "sigo.name": "SIGO-23 实现",
      },
    });
    expect(facts.pid).toBeGreaterThan(0);
    // Process actually exists and is the login shell (or the command it exec'd into).
    expect(() => process.kill(facts.pid, 0)).not.toThrow();

    // Expected PATH comes from an independent source: run a login shell directly with the same environment.
    await expect
      .poll(() => (existsSync(out) ? readFileSync(out, "utf8") : ""), { timeout: 10_000 })
      .not.toBe("");
    const expected = execFileSync(shell, ["-l", "-c", 'printf %s "$PATH"'], {
      env: hcEnv,
      cwd: home,
      encoding: "utf8",
    });
    expect(readFileSync(out, "utf8")).toBe(expected);
    console.log("真实 core 新建终端", {
      address,
      pid: facts.pid,
      cwd: facts.cwd,
      labels: facts.labels,
    });

    // Layout write failure: the newly opened terminal is killed and removed from the directory, and layout version is unchanged.
    // Record the address opened by run and confirm in core that it actually became live; otherwise "unchanged directory" could just mean it never opened.
    const before = JSON.parse(run("ls", "--all", "--json")).terminals.map(
      ({ address }: { address: string }) => address,
    );
    const opened: { address: string; state: string }[] = [];
    const recording: typeof launcher = {
      ...launcher,
      run: async (request) => {
        const started = await launcher.run(request);
        opened.push({
          address: started.address,
          state: JSON.parse(run("get", started.address, "--json")).state,
        });
        return started;
      },
    };
    const documents = session.documents(AbortSignal.timeout(10_000));
    const failing: CoreDocuments = {
      read: documents.read,
      write: async () => {
        throw new Error("layout write failed");
      },
    };
    await expect(
      createTerminal(
        failing,
        recording,
        shell,
        create(2, {
          placement: { kind: "tab", spaceId: "sp-a" },
          run: { kind: "command", command: "sleep 30" },
          worktree: null,
        }),
      ),
    ).rejects.toThrow("layout write failed");
    expect(opened).toEqual([{ address: expect.stringMatching(/^t\d+$/), state: "live" }]);
    expect(before).not.toContain(opened[0]!.address);
    const after = JSON.parse(run("ls", "--all", "--json")).terminals.map(
      ({ address }: { address: string }) => address,
    );
    expect(after).not.toContain(opened[0]!.address);
    expect(after).toEqual(before);
    expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(2);
  } finally {
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("真实 core：继承的目录在启动时失效，登录 shell 在主目录启动", async () => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  const root = realpathSync(mkdtempSync("/tmp/hb-split-cwd-"));
  const home = join(root, "core");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    core = await startCore(home, "split-cwd-probe");
    const signal = AbortSignal.timeout(10_000);
    const [session] = await new CoreSessions([core.socketPath]).list(signal);
    if (!session) throw new Error("找不到隔离 core。");
    const launcher = coreTerminalLauncher(session, undefined, session.coreId, signal, home);
    const { address } = await launcher.run({
      argv: ["/bin/sh", "-l"],
      cwd: join(home, "deleted"),
      fallbackCwd: home,
      labels: {},
    });
    expect(await coreRpc(core.socketPath, "terminal.get", { terminal: address })).toMatchObject({
      result: { state: "live", cwd: home, argv: ["/bin/sh", "-l"] },
    });
  } finally {
    await core?.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
