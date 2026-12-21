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
import { z } from "zod";

import {
  layoutEditSchema,
  layoutIds,
  layoutReceiptSchema,
  readLayoutEvents,
  type LayoutEdit,
  type LayoutIntent,
} from "../../contexts/layout/src/contract.ts";
import { startCoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, coreRpc, layoutRpc, linkCoreMachine, startCore } from "./core-fixture.ts";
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
  const proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
  const env = isolatedEnv(root, home, proxy.socketPath);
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
    // The launch receipt sets the new Space folder even while terminal lookups are delayed.
    const lookups = proxy.holdMethod("terminal.get");
    let response: Response;
    try {
      response = await owner("/api/layout/edit", createSpace, AbortSignal.timeout(5_000));
      expect(lookups.heldCount()).toBe(0);
    } finally {
      lookups.release();
    }
    expect(response.status).toBe(200);
    const receipt = layoutReceiptSchema.parse(await response.json());
    expect(receipt.obsolete).toBe(false);
    expect(receipt.snapshot.version).toBe(2);

    const newSpace = receipt.snapshot.value?.spaces.find(
      (sp) => sp.id === layoutIds(createSpace.intent).spaceId,
    );
    expect(newSpace?.folder).toBe(home);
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
      () => proxy.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

for (const fault of [
  "lost receipt",
  "connection loss",
  "committed then removed",
  "committed then mirrored",
  "concurrent rename",
  "concurrent rebound",
  "concurrent move",
  "concurrent close",
  "lost launch",
  "lost launch then rebound",
  "lost launch then pane ID collision",
  "lost launch then removed",
] as const) {
  test(`routed split handles ${fault}`, async () => {
    test.skip(!hc, "Requires isolated herdr-core (SIGO_TEST_HC).");
    if (!hc) throw new Error("Missing isolated herdr-core.");
    const root = realpathSync(mkdtempSync("/tmp/hb-routed-"));
    const frontHome = join(root, "front");
    const machineHome = join(root, "machine");
    const front = await startCore(frontHome, "front-probe");
    const machine = await startCore(machineHome, "machine-probe");
    const proxy = await startCoreFaultProxy(front.socketPath, join(root, "proxy.sock"));
    const env = isolatedEnv(root, frontHome, proxy.socketPath);
    const daemon = runHostDaemon(env, 15_000, false);
    const observer = new AbortController();
    try {
      await linkCoreMachine(
        hc,
        { home: frontHome, socket: front.socketPath },
        { home: machineHome, socket: machine.socketPath },
        join(root, "via"),
      );
      const origin = await daemon.origin;
      const owner = await localOwnerFetch(env.SIGO_STATE_DIR!, origin);
      const coreId = await resolveCoreId(machine.socketPath);
      expect(
        (await layoutRpc(machine.socketPath, "doc.set", { version: 0, value: seed })).result,
      ).toEqual({ version: 1 });
      await expect.poll(async () => (await owner("/api/layout", { coreId })).status).toBe(200);
      const stream = await owner(
        "/api/layout/watch",
        { coreId },
        AbortSignal.any([observer.signal, AbortSignal.timeout(20_000)]),
      );
      expect(stream.status).toBe(200);
      if (!stream.body) throw new Error("Missing observer stream");
      const snapshots = readLayoutEvents(stream.body.pipeThrough(new TextDecoderStream()));
      expect((await snapshots.next()).value).toMatchObject({
        snapshot: { version: 1, value: seed },
      });

      const edit = createPayload(coreId, 1, {
        placement: {
          kind: "split-current-directory",
          spaceId: "sp-a",
          tabId: "tb-1",
          paneId: "p-1",
          direction: "right",
          terminal: "t7",
        },
        run: { kind: "command", command: "sleep 60" },
        worktree: null,
      });
      const listTerminals = async () =>
        z
          .object({
            terminals: z.array(z.object({ address: z.string() })),
          })
          .parse((await coreRpc(machine.socketPath, "terminal.list", { all: true })).result)
          .terminals.map(({ address }) => address);
      const originalAddresses = await listTerminals();
      let expectedVersion = 2;
      let obsolete = false;
      let startedAddress: string | undefined;
      let response: Response;
      if (fault.startsWith("concurrent")) {
        // The first terminal.run has executed, and the Host still holds its original version.
        const held = proxy.holdNextReply("terminal.run");
        const editing = owner("/api/layout/edit", edit);
        try {
          await held.held;
          startedAddress = (await listTerminals()).find(
            (address) => !originalAddresses.includes(address),
          );
          const next = structuredClone(seed);
          const space = next.spaces[0]!;
          const tab = space.tabs[0]!;
          space.name = "Independent edit";
          if (fault === "concurrent rebound") tab.root.children[0]!.content.terminal = "t6";
          if (fault === "concurrent move") {
            space.tabs.push({ ...structuredClone(tab), id: "tb-2" });
          }
          if (fault === "concurrent move" || fault === "concurrent close") {
            space.tabs = space.tabs.filter(({ id }) => id !== "tb-1");
          }
          expect(
            (await layoutRpc(machine.socketPath, "doc.set", { version: 1, value: next })).result,
          ).toEqual({ version: 2 });
          obsolete = fault !== "concurrent rename";
          expectedVersion = obsolete ? 2 : 3;
        } finally {
          held.release();
        }
        response = await editing;
      } else {
        const dropped = proxy.dropNextReply(
          fault.startsWith("lost launch") ? "terminal.run" : "doc.set",
        );
        const editing = owner("/api/layout/edit", edit);
        await dropped;
        startedAddress = (await listTerminals()).find(
          (address) => !originalAddresses.includes(address),
        );
        if (fault === "lost launch then rebound") {
          const next = structuredClone(seed);
          next.spaces[0]!.tabs[0]!.root.children[0]!.content.terminal = "t6";
          expect(
            (await layoutRpc(machine.socketPath, "doc.set", { version: 1, value: next })).result,
          ).toEqual({ version: 2 });
        }
        if (fault === "lost launch then pane ID collision") {
          const next = structuredClone(seed);
          next.spaces[0]!.tabs[0]!.root.children.push({
            id: layoutIds(edit.intent).paneId,
            type: "block",
            content: { terminal: "t6" },
          });
          expect(
            (await layoutRpc(machine.socketPath, "doc.set", { version: 1, value: next })).result,
          ).toEqual({ version: 2 });
        }
        if (fault === "lost launch then removed") {
          expect(startedAddress).toBeDefined();
          expect(
            (
              await coreRpc(machine.socketPath, "terminal.kill", {
                terminal: startedAddress,
              })
            ).error,
          ).toBeUndefined();
          expect(
            (
              await coreRpc(machine.socketPath, "terminal.rm", {
                terminal: startedAddress,
              })
            ).error,
          ).toBeUndefined();
        }
        if (!fault.startsWith("lost launch")) {
          expect((await layoutRpc(machine.socketPath, "doc.get")).result).toMatchObject({
            version: 2,
          });
          if (fault === "connection loss") proxy.closeAllConnections();
          if (fault === "committed then removed") {
            expect(
              (await layoutRpc(machine.socketPath, "doc.set", { version: 2, value: seed })).result,
            ).toEqual({ version: 3 });
          }
          if (fault === "committed then mirrored") {
            const { value } = z
              .object({
                value: z
                  .object({
                    spaces: z.array(
                      z
                        .object({
                          tabs: z.array(
                            z
                              .object({
                                root: z
                                  .object({
                                    children: z.array(z.unknown()),
                                  })
                                  .passthrough(),
                              })
                              .passthrough(),
                          ),
                        })
                        .passthrough(),
                    ),
                  })
                  .passthrough(),
              })
              .parse((await layoutRpc(machine.socketPath, "doc.get")).result);
            value.spaces[0]!.tabs[0]!.root.children.unshift({
              id: "external-mirror",
              type: "block",
              content: { terminal: startedAddress },
            });
            expect(
              (await layoutRpc(machine.socketPath, "doc.set", { version: 2, value })).result,
            ).toEqual({ version: 3 });
            expectedVersion = 3;
          }
        }
        response = await editing;
        if (fault === "lost launch then rebound") {
          obsolete = true;
        }
      }
      expect(startedAddress).toBeDefined();
      if (fault === "lost launch then pane ID collision") {
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "placement_unavailable" });
        expect((await layoutRpc(machine.socketPath, "doc.get")).result).toMatchObject({
          version: 2,
        });
        expect(proxy.stats().methodCounts["doc.set"] ?? 0).toBe(0);
      } else if (fault === "lost launch then removed" || fault === "committed then removed") {
        expect(response.status).toBe(504);
        const version = fault === "committed then removed" ? 3 : 1;
        expect((await owner("/api/layout/edit", { ...edit, version })).status).toBe(504);
        expect((await layoutRpc(machine.socketPath, "doc.get")).result).toMatchObject({
          version,
        });
        expect(proxy.stats().methodCounts["doc.set"] ?? 0).toBe(
          fault === "committed then removed" ? 1 : 0,
        );
      } else {
        expect(response.status).toBe(200);
        const receipt = layoutReceiptSchema.parse(await response.json());
        expect(receipt.obsolete).toBe(obsolete);
        expect(receipt.snapshot.version).toBe(expectedVersion);
        expect((await layoutRpc(machine.socketPath, "doc.get")).result).toEqual(receipt.snapshot);
        if (obsolete) {
          expect(receipt.createdPaneId).toBeUndefined();
          if (fault.startsWith("concurrent")) {
            expect(receipt.snapshot.value?.spaces[0]?.name).toBe("Independent edit");
          }
          if (fault === "lost launch then rebound") {
            expect(proxy.stats().methodCounts["doc.set"] ?? 0).toBe(0);
            expect(
              (await owner("/api/layout/edit", { ...edit, version: expectedVersion })).status,
            ).toBe(504);
          }
        } else {
          const paneId = layoutIds(edit.intent).paneId;
          expect(receipt.createdPaneId).toBe(paneId);
          const rootNode = z
            .object({ children: z.array(z.unknown()) })
            .parse(receipt.snapshot.value?.spaces[0]?.tabs[0]?.root);
          const group = z
            .object({ children: z.array(z.unknown()) })
            .parse(rootNode.children.at(-1));
          expect(group.children).toContainEqual({
            id: paneId,
            type: "block",
            content: { terminal: startedAddress },
          });
          expect((await owner("/api/layout/edit", edit)).status).toBe(200);
          const expectedWrites = fault === "concurrent rename" ? 2 : 1;
          expect(proxy.stats().methodCounts["doc.set"]).toBe(expectedWrites);
        }
        for (;;) {
          const observed = await snapshots.next();
          expect(observed.done).toBe(false);
          if (observed.value?.snapshot.version === expectedVersion) {
            expect(observed.value.snapshot).toEqual(receipt.snapshot);
            break;
          }
        }
      }
      if (fault === "lost launch") {
        expect(
          (
            await layoutRpc(machine.socketPath, "doc.set", {
              version: expectedVersion,
              value: seed,
            })
          ).result,
        ).toEqual({ version: expectedVersion + 1 });
        expect(
          (await owner("/api/layout/edit", { ...edit, version: expectedVersion + 1 })).status,
        ).toBe(504);
      }
      expect(await listTerminals()).toEqual(
        obsolete ||
          fault === "lost launch then removed" ||
          fault === "lost launch then pane ID collision"
          ? originalAddresses
          : [...originalAddresses, startedAddress],
      );
      expect(proxy.stats().methodCounts["terminal.run"]).toBe(1);
      expect((await layoutRpc(front.socketPath, "doc.get")).result).toMatchObject({ version: 0 });
    } finally {
      observer.abort();
      await cleanUp(
        () => daemon.stop(),
        () => proxy.stop(),
        () => front.stop(),
        () => machine.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
