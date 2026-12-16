// Black-box `create-terminal` verification against a real isolated `herdr-core` and compiled daemon
// (ADR-0008, SIGO-111, SIGO-841): drives `/api/layout` and `/api/layout/edit` via public protocol
// test helpers (never importing Host daemon or context server modules) and verifies cwd, process
// liveness, labels, login shell PATH, unknown-field preservation, close dispositions, and fallback
// directory handling when a requested folder is missing.
// Skipped when SIGO_TEST_HC is unset.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  layoutEditSchema,
  layoutIds,
  layoutReceiptSchema,
  type LayoutEdit,
  type LayoutIntent,
} from "../../contexts/layout/src/contract.ts";
import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";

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
          name: "Finish",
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

function createPayload(
  coreId: string,
  version: number,
  intent: Omit<CreateEdit["intent"], "kind" | "id"> & { id?: string },
) {
  const edit = layoutEditSchema.parse({
    coreId,
    version,
    intent: { kind: "create-terminal", id: crypto.randomUUID(), ...intent },
  });
  if (edit.intent.kind !== "create-terminal") throw new Error("Expected create-terminal intent.");
  return { ...edit, intent: edit.intent };
}

function isolatedEnv(root: string, home: string, coreSocket: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SIGO_STATE_DIR: join(root, "state"),
    HC_SESSION: basename(home),
    HC_SOCKET: coreSocket,
    SIGO_PORT: "0",
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
  };
  delete env.SIGO_RELAY_ORIGIN;
  return env;
}

async function resolveCoreId(coreSocket: string): Promise<string> {
  const status = await coreRpc(coreSocket, "server.status", {});
  const coreId =
    status.result &&
    typeof status.result === "object" &&
    "core" in status.result &&
    status.result.core &&
    typeof status.result.core === "object" &&
    "id" in status.result.core &&
    typeof status.result.core.id === "string"
      ? status.result.core.id
      : undefined;
  if (!coreId)
    throw new Error(`Unable to read core.id from server.status: ${JSON.stringify(status)}`);
  return coreId;
}

test("real core black-box: new terminal lands with expected cwd, pid, labels, login shell PATH, and preserves unknown layout fields", async () => {
  test.skip(!hc, "Requires isolated herdr-core (SIGO_TEST_HC).");
  const root = realpathSync(mkdtempSync("/tmp/hb-create-hc-"));
  const home = join(root, basename(root));
  const core = await startCore(home, "create-probe");
  const env = isolatedEnv(root, home, core.socketPath);
  const daemon = runHostDaemon(env, 15_000, false);
  const runHc = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: home, encoding: "utf8", timeout: 10_000 });
  try {
    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed })).result,
    ).toEqual({ version: 1 });

    const origin = await daemon.origin;
    const owner = await localOwnerFetch(env.SIGO_STATE_DIR!, origin);
    const coreId = await resolveCoreId(core.socketPath);
    await expect
      .poll(async () => (await owner("/api/layout", { coreId })).status, { timeout: 10_000 })
      .toBe(200);
    const shell = userInfo().shell || process.env.SHELL || "/bin/sh";
    const out = join(home, "path.txt");
    const edit = createPayload(coreId, 1, {
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "command", command: `printf %s "$PATH" > ${out}; sleep 30` },
      worktree: null,
      name: "SIGO-23 Impl",
    });

    const response = await owner("/api/layout/edit", edit);
    expect(response.status).toBe(200);
    const receipt = layoutReceiptSchema.parse(await response.json());
    expect(receipt.obsolete).toBe(false);
    expect(receipt.snapshot.version).toBe(2);

    const { value } = (await layoutRpc(core.socketPath, "doc.get")).result as {
      value: {
        futureLayout: { keep: boolean };
        spaces: {
          tabs: { root: { children: { content: { terminal: string } }[] } }[];
        }[];
      };
    };
    expect(value.futureLayout).toEqual({ keep: true });
    const address = value.spaces[0]!.tabs[1]!.root.children[0]!.content.terminal;

    const facts = JSON.parse(runHc("get", address, "--json")) as {
      state: string;
      cwd: string;
      argv: string[];
      labels: Record<string, string>;
      pid: number;
    };
    expect(facts).toMatchObject({
      state: "live",
      cwd: home,
      argv: [shell, "-l", "-c", `printf %s "$PATH" > ${out}; sleep 30`],
      labels: {
        "herdr.space": "sp-a",
        "herdr.tab": layoutIds(edit.intent).tabId,
        "sigo.name": "SIGO-23 Impl",
      },
    });
    expect(facts.pid).toBeGreaterThan(0);
    expect(() => process.kill(facts.pid, 0)).not.toThrow();

    // Expected PATH comes from an independent login shell probe in the exact same environment.
    await expect
      .poll(() => (existsSync(out) ? readFileSync(out, "utf8") : ""), { timeout: 10_000 })
      .not.toBe("");
    const expectedPath = execFileSync(shell, ["-l", "-c", 'printf %s "$PATH"'], {
      env,
      cwd: home,
      encoding: "utf8",
    });
    expect(readFileSync(out, "utf8")).toBe(expectedPath);

    // Invalid worktree rejection must not start or leak any terminal in core.
    const beforeReject = (
      JSON.parse(runHc("ls", "--all", "--json")) as { terminals: { address: string }[] }
    ).terminals.map((t) => t.address);
    const rejected = await owner(
      "/api/layout/edit",
      createPayload(coreId, 2, {
        placement: { kind: "tab", spaceId: "sp-a" },
        run: { kind: "command", command: "sleep 30" },
        worktree: join(home, "nonexistent-worktree"),
      }),
    );
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: "invalid_worktree" });
    const afterReject = (
      JSON.parse(runHc("ls", "--all", "--json")) as { terminals: { address: string }[] }
    ).terminals.map((t) => t.address);
    expect(afterReject).toEqual(beforeReject);
    expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(2);

    // Closing the newly created tab with `disposition: "end"` terminates and removes the terminal.
    const closed = await owner(
      "/api/layout/edit",
      layoutEditSchema.parse({
        coreId,
        version: 2,
        intent: {
          kind: "close-tab",
          spaceId: "sp-a",
          tabId: layoutIds(edit.intent).tabId,
          disposition: "end",
        },
      }),
    );
    expect(closed.status).toBe(200);
    expect(layoutReceiptSchema.parse(await closed.json()).snapshot.version).toBe(3);
    const afterClose = (
      JSON.parse(runHc("ls", "--all", "--json")) as { terminals: { address: string }[] }
    ).terminals.map((t) => t.address);
    expect(afterClose).not.toContain(address);
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("real core black-box: missing requested folder falls back to home directory and starts login shell", async () => {
  test.skip(!hc, "Requires isolated herdr-core (SIGO_TEST_HC).");
  const root = realpathSync(mkdtempSync("/tmp/hb-split-cwd-"));
  const home = join(root, "core");
  const core = await startCore(home, "split-cwd-probe");
  const env = isolatedEnv(root, home, core.socketPath);
  const daemon = runHostDaemon(env, 15_000, false);
  try {
    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed })).result,
    ).toEqual({ version: 1 });

    const origin = await daemon.origin;
    const owner = await localOwnerFetch(env.SIGO_STATE_DIR!, origin);
    const coreId = await resolveCoreId(core.socketPath);
    await expect
      .poll(async () => (await owner("/api/layout", { coreId })).status, { timeout: 10_000 })
      .toBe(200);
    const shell = userInfo().shell || process.env.SHELL || "/bin/sh";

    const createSpace = createPayload(coreId, 1, {
      placement: { kind: "space", folder: join(home, "deleted") },
      run: { kind: "shell" },
      worktree: null,
    });
    const response = await owner("/api/layout/edit", createSpace);
    expect(response.status).toBe(200);
    const receipt = layoutReceiptSchema.parse(await response.json());
    expect(receipt.obsolete).toBe(false);
    expect(receipt.snapshot.version).toBe(2);

    const newSpace = receipt.snapshot.value?.spaces.find(
      (sp) => sp.id === layoutIds(createSpace.intent).spaceId,
    );
    const createdAddress = JSON.stringify(newSpace).match(/"terminal":"([^"]+)"/)?.[1];
    expect(createdAddress).toBeTruthy();
    expect(
      await coreRpc(core.socketPath, "terminal.get", { terminal: createdAddress }),
    ).toMatchObject({
      result: { state: "live", cwd: home, argv: [shell, "-l"] },
    });
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
