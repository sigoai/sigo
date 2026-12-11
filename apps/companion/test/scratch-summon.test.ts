import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import type { LayoutDocument } from "@sigo/layout/contract";
import {
  SCRATCH_REMOVE_PATH,
  SCRATCH_SUMMON_PATH,
  SCRATCH_TERMINAL_LABEL,
  scratchRemoveReceiptSchema,
  scratchSummonReceiptSchema,
} from "@sigo/terminals/contract";
import { ScratchTerminals, TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

import { handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";

interface FakeTerminal {
  address: string;
  state: "live" | "finished";
  cwd: string;
  labels: Record<string, string>;
}

interface FakeMachine {
  id: string;
  name: string;
  state: string;
  host: string;
  version: string;
  since_ms: number | null;
  why: string | null;
}

class FakeCore {
  readonly server: Server;
  terminals: FakeTerminal[] = [];
  machines: FakeMachine[] = [];
  layout: LayoutDocument = { spaces: [] };
  layoutVersion = 1;
  machineLayouts = new Map<string, LayoutDocument>();
  readonly removed: string[] = [];
  readonly labelUpdates: Array<{ address: string; labels: Record<string, string> }> = [];
  readonly runRequests: Array<{
    argv: string[];
    cwd: string | null;
    on?: string | undefined;
    labels: Record<string, string>;
  }> = [];
  onExec:
    | ((params: { argv: string[]; cwd?: string; on?: string }) => {
        code: number;
        stdout?: string;
        stderr?: string;
      })
    | undefined;
  #next = 20;

  constructor(cwd: string) {
    this.terminals.push({ address: "t1", state: "live", cwd, labels: {} });
    this.server = createServer((socket) => {
      socket.on("error", () => {});
      createInterface({ input: socket }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        const reply = (result: unknown) =>
          socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
        const fail = (kind: string) =>
          socket.write(
            `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: 1, message: kind, data: { kind } } })}\n`,
          );

        if (method === "hello") return reply({ core: { id: "core-1" }, generation: 1 });
        if (method === "terminal.list") {
          return reply({
            ...(this.machines.length > 0 && { machines: this.machines }),
            terminals: this.terminals,
          });
        }
        if (method === "doc.get") {
          const doc = params?.on
            ? (this.machineLayouts.get(params.on) ?? { spaces: [] })
            : this.layout;
          return reply({ version: this.layoutVersion, value: doc });
        }
        if (method === "doc.set") {
          if (params.version !== this.layoutVersion) return fail("conflict");
          this.layoutVersion += 1;
          if (params?.on) this.machineLayouts.set(params.on, params.value);
          else this.layout = params.value;
          return reply({ version: this.layoutVersion });
        }
        if (method === "machine.exec") {
          const outcome = this.onExec?.(params) ?? { code: 1, stdout: "", stderr: "" };
          return reply({
            code: outcome.code,
            stdout: Buffer.from(outcome.stdout ?? "", "utf8").toString("base64"),
            stderr: Buffer.from(outcome.stderr ?? "", "utf8").toString("base64"),
            timed_out: false,
            truncated: false,
          });
        }
        const terminal = this.terminals.find(({ address }) => address === params?.terminal);
        if (method === "terminal.get") {
          if (!terminal) return fail("not_found");
          return reply({ ...terminal, argv: ["/bin/sh"], name: null, keep: false });
        }
        if (method === "terminal.run") {
          const bare = `s${this.#next++}`;
          const address = params.on ? `${params.on}/${bare}` : bare;
          this.runRequests.push({
            argv: params.argv,
            cwd: params.cwd,
            on: params.on,
            labels: params.labels ?? {},
          });
          this.terminals.push({
            address,
            state: "live",
            cwd: params.cwd,
            labels: params.labels ?? {},
          });
          return reply({ address });
        }
        if (method === "terminal.kill") {
          if (!terminal) return fail("not_found");
          terminal.state = "finished";
          return reply({ ...terminal });
        }
        if (method === "terminal.rm") {
          if (!terminal) return fail("not_found");
          this.removed.push(terminal.address);
          this.terminals = this.terminals.filter((item) => item !== terminal);
          return reply({ removed: terminal.address });
        }
        if (method === "terminal.label") {
          if (!terminal) return fail("not_found");
          const updates: Record<string, string> = params.labels ?? {};
          this.labelUpdates.push({ address: terminal.address, labels: updates });
          const next = { ...terminal.labels };
          for (const [key, value] of Object.entries(updates)) {
            if (value === "") delete next[key];
            else next[key] = value;
          }
          terminal.labels = next;
          return reply({ labels: next });
        }
        fail("unsupported");
      });
    });
  }
}

function initGitRepo(dir: string) {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "pipe" });
  writeFileSync(join(dir, "README.md"), "# repo\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "init"], {
    cwd: dir,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

async function start(overrides?: {
  active?: boolean;
  mayControl?: boolean;
  authorize?: "invalid_proof" | "invalid_request" | undefined;
}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-companion-scratch-"));
  const workDir = join(root, "workspace");
  mkdirSync(workDir, { recursive: true });
  const canonicalDir = realpathSync(workDir);
  const socket = join(root, "core.sock");
  const core = new FakeCore(canonicalDir);
  core.server.listen(socket);
  await once(core.server, "listening");
  cleanups.push(() => {
    core.server.close();
    rmSync(root, { recursive: true, force: true });
  });

  const coreSessions = new CoreSessions([socket]);
  const options = {
    coreSessions,
    environmentId: "env-1",
    terminalControl: new TerminalControl(coreSessions, "env-1"),
    reruns: new TerminalReruns(coreSessions, "env-1"),
    scratches: new ScratchTerminals(coreSessions, "env-1"),
  };

  const call = (body: unknown, path = SCRATCH_SUMMON_PATH) =>
    handleWorkbenchApi(
      {
        method: "POST",
        path,
        json: async () => body,
      },
      options,
      {
        controlScopeId: "scope",
        mayControl: () => overrides?.mayControl ?? true,
        holder: () => ({ kind: "computer" }),
        active: () => overrides?.active ?? true,
        authorize: () => overrides?.authorize,
        watch: () => () => {},
      },
    );

  return { call, core, canonicalDir, root };
}

test("POST /api/scratch/summon creates and reuses a labeled Scratch terminal", async () => {
  const { call, core, canonicalDir } = await start();
  const reference = { environmentId: "env-1", coreId: "core-1", address: "t1" };

  const firstRes = await call({ reference });
  expect(firstRes.status).toBe(200);
  const first = scratchSummonReceiptSchema.parse(await firstRes.json());
  expect(first.root).toBe(canonicalDir);
  expect(first.name).toBe(basename(canonicalDir));
  expect(core.terminals.find((t) => t.address === first.reference.address)?.labels).toEqual({
    [SCRATCH_TERMINAL_LABEL]: canonicalDir,
  });

  const secondRes = await call({ reference });
  expect(secondRes.status).toBe(200);
  expect(scratchSummonReceiptSchema.parse(await secondRes.json())).toEqual(first);
});

test("POST /api/scratch/summon enforces session, proof, control permission, and valid input", async () => {
  const reference = { environmentId: "env-1", coreId: "core-1", address: "t1" };

  const inactive = await start({ active: false });
  expect((await inactive.call({ reference })).status).toBe(401);

  const badProof = await start({ authorize: "invalid_proof" });
  expect((await badProof.call({ reference })).status).toBe(403);

  const noControl = await start({ mayControl: false });
  expect((await noControl.call({ reference })).status).toBe(403);

  const ok = await start();
  expect((await ok.call({ bad: true })).status).toBe(400);
  expect((await ok.call({ reference: { ...reference, address: "missing" } })).status).toBe(404);
});

test("POST /api/scratch/summon supports authorized File pane targets and rejects unauthorized paths (SIGO-606)", async () => {
  const { call, core, root } = await start();
  const repoDir = join(root, "repo-a");
  const nestedFile = join(repoDir, "src", "app.ts");
  const outsideFile = join(root, "outside", "secret.txt");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(root, "outside"), { recursive: true });
  initGitRepo(repoDir);
  writeFileSync(nestedFile, "export const app = 1;\n");
  writeFileSync(outsideFile, "secret\n");
  const realRepo = realpathSync(repoDir);
  const realNestedFile = realpathSync(nestedFile);

  core.layout = {
    spaces: [
      {
        id: "sp-a",
        name: "Repo A",
        folder: realRepo,
        tabs: [
          {
            id: "tab-1",
            name: "File Tab",
            root: { id: "pane-file", type: "block", content: { file: { path: realNestedFile } } },
          },
        ],
      },
    ],
  };

  // Authorized pinned File pane resolves to Git root.
  const fileRes = await call({
    target: {
      kind: "file",
      environmentId: "env-1",
      coreId: "core-1",
      path: realNestedFile,
    },
  });
  expect(fileRes.status).toBe(200);
  const fileReceipt = scratchSummonReceiptSchema.parse(await fileRes.json());
  expect(fileReceipt.root).toBe(realRepo);
  expect(fileReceipt.name).toBe("repo-a");

  // Space target for the same Project repository reuses the exact same Scratch terminal.
  const spaceRes = await call({
    target: {
      kind: "space",
      environmentId: "env-1",
      coreId: "core-1",
      spaceId: "sp-a",
    },
  });
  expect(spaceRes.status).toBe(200);
  expect(scratchSummonReceiptSchema.parse(await spaceRes.json())).toEqual(fileReceipt);

  // Unauthorized arbitrary file path is rejected with 403 outside_root.
  const deniedRes = await call({
    target: {
      kind: "file",
      environmentId: "env-1",
      coreId: "core-1",
      path: realpathSync(outsideFile),
    },
  });
  expect(deniedRes.status).toBe(403);

  // Relative file path is rejected with 400 invalid_request.
  const relativeRes = await call({
    target: {
      kind: "file",
      environmentId: "env-1",
      coreId: "core-1",
      path: "src/app.ts",
    },
  });
  expect(relativeRes.status).toBe(400);
});

test("POST /api/scratch/summon resolves empty-tab Space targets from Project repository folder (SIGO-606)", async () => {
  const { call, core, root } = await start();
  const repoDir = join(root, "empty-tab-repo");
  const subDir = join(repoDir, "packages", "web");
  mkdirSync(subDir, { recursive: true });
  initGitRepo(repoDir);
  const realRepo = realpathSync(repoDir);
  const realSub = realpathSync(subDir);

  core.layout = {
    spaces: [
      {
        id: "sp-empty",
        name: "Empty Space",
        folder: realSub,
        tabs: [],
      },
    ],
  };

  const res = await call({
    target: {
      kind: "space",
      environmentId: "env-1",
      coreId: "core-1",
      spaceId: "sp-empty",
    },
  });
  expect(res.status).toBe(200);
  const receipt = scratchSummonReceiptSchema.parse(await res.json());
  expect(receipt.root).toBe(realRepo);
  expect(receipt.name).toBe("empty-tab-repo");

  const missingRes = await call({
    target: {
      kind: "space",
      environmentId: "env-1",
      coreId: "core-1",
      spaceId: "nonexistent",
    },
  });
  expect(missingRes.status).toBe(404);
});

test("POST /api/scratch/summon routes terminal, File pane, and Space targets to a remote machine target (SIGO-606)", async () => {
  const { call, core } = await start();
  core.machines.push({
    id: "machine-vps",
    name: "vps",
    state: "connected",
    host: "vps.internal",
    version: "0.1.23",
    since_ms: null,
    why: null,
  });
  core.terminals.push({
    address: "vps/t1",
    state: "live",
    cwd: "/srv/remote-repo/packages/api",
    labels: {},
  });
  core.machineLayouts.set("vps", {
    spaces: [
      {
        id: "sp-remote",
        name: "Remote Repo",
        folder: "/srv/remote-repo",
        tabs: [
          {
            id: "tab-remote",
            name: "File",
            root: {
              id: "p-file",
              type: "block",
              content: { file: { path: "/srv/remote-repo/README.md" } },
            },
          },
        ],
      },
      {
        id: "sp-remote-plain",
        name: "Remote Plain",
        folder: "/opt/plain-remote",
        tabs: [],
      },
    ],
  });
  core.onExec = ({ argv, cwd }) => {
    if (argv[0] === "git") {
      if (cwd?.startsWith("/srv/remote-repo")) return { code: 0, stdout: "/srv/remote-repo\n" };
      return { code: 128, stderr: "not a git repo" };
    }
    if (argv[0] === "sh") {
      const target = argv.at(-1) ?? "";
      return { code: 0, stdout: `${target}\n` };
    }
    return { code: 1 };
  };

  // Terminal summon on remote machine Git repo.
  const termRes = await call({
    target: {
      kind: "terminal",
      reference: { environmentId: "env-1", coreId: "machine-vps", address: "t1" },
    },
  });
  expect(termRes.status).toBe(200);
  const termReceipt = scratchSummonReceiptSchema.parse(await termRes.json());
  expect(termReceipt.reference.coreId).toBe("machine-vps");
  expect(termReceipt.root).toBe("/srv/remote-repo");
  expect(termReceipt.name).toBe("remote-repo");
  expect(core.runRequests[0]).toMatchObject({ on: "vps", argv: [], cwd: "/srv/remote-repo" });

  // File pane on the same remote Git repo reuses the exact same remote Scratch terminal.
  const fileRes = await call({
    target: {
      kind: "file",
      environmentId: "env-1",
      coreId: "machine-vps",
      path: "/srv/remote-repo/README.md",
    },
  });
  expect(fileRes.status).toBe(200);
  expect(scratchSummonReceiptSchema.parse(await fileRes.json())).toEqual(termReceipt);

  // Empty-tab Space on remote machine outside Git falls back to remote folder.
  const plainSpaceRes = await call({
    target: {
      kind: "space",
      environmentId: "env-1",
      coreId: "machine-vps",
      spaceId: "sp-remote-plain",
    },
  });
  expect(plainSpaceRes.status).toBe(200);
  const plainReceipt = scratchSummonReceiptSchema.parse(await plainSpaceRes.json());
  expect(plainReceipt.reference.coreId).toBe("machine-vps");
  expect(plainReceipt.root).toBe("/opt/plain-remote");
  expect(plainReceipt.name).toBe("plain-remote");
  expect(core.runRequests[1]).toMatchObject({ on: "vps", argv: [], cwd: "/opt/plain-remote" });
});

test("POST /api/scratch/summon removes a finished Scratch and launches a fresh shell (SIGO-611)", async () => {
  const { call, core } = await start();
  const reference = { environmentId: "env-1", coreId: "core-1", address: "t1" };

  const first = scratchSummonReceiptSchema.parse(await (await call({ reference })).json());
  const firstRecord = core.terminals.find((t) => t.address === first.reference.address);
  expect(firstRecord).toBeDefined();
  if (firstRecord) firstRecord.state = "finished";

  const secondRes = await call({ reference });
  expect(secondRes.status).toBe(200);
  const second = scratchSummonReceiptSchema.parse(await secondRes.json());
  expect(second.reference.address).not.toBe(first.reference.address);
  expect(core.removed).toContain(first.reference.address);
  expect(core.terminals.some((t) => t.address === first.reference.address)).toBe(false);
});

test("POST /api/scratch/remove deletes only labeled Scratch terminals and enforces auth (SIGO-611)", async () => {
  const { call, core } = await start();
  const baseRef = { environmentId: "env-1", coreId: "core-1", address: "t1" };
  const summoned = scratchSummonReceiptSchema.parse(
    await (await call({ reference: baseRef })).json(),
  );
  const record = core.terminals.find((t) => t.address === summoned.reference.address);
  if (record) record.state = "finished";

  // Refuses to remove a non-Scratch terminal.
  const nonScratchRes = await call({ reference: baseRef }, SCRATCH_REMOVE_PATH);
  expect(nonScratchRes.status).toBe(404);
  expect(core.terminals.find((t) => t.address === "t1")?.state).toBe("live");

  // Removes the labeled Scratch terminal.
  const removeRes = await call({ reference: summoned.reference }, SCRATCH_REMOVE_PATH);
  expect(removeRes.status).toBe(200);
  expect(scratchRemoveReceiptSchema.parse(await removeRes.json())).toEqual({ removed: true });
  expect(core.removed).toContain(summoned.reference.address);
  expect(core.terminals.some((t) => t.address === summoned.reference.address)).toBe(false);

  // Auth & validation checks.
  expect((await call({ bad: true }, SCRATCH_REMOVE_PATH)).status).toBe(400);
  const inactive = await start({ active: false });
  expect((await inactive.call({ reference: baseRef }, SCRATCH_REMOVE_PATH)).status).toBe(401);
  const badProof = await start({ authorize: "invalid_proof" });
  expect((await badProof.call({ reference: baseRef }, SCRATCH_REMOVE_PATH)).status).toBe(403);
  const noControl = await start({ mayControl: false });
  expect((await noControl.call({ reference: baseRef }, SCRATCH_REMOVE_PATH)).status).toBe(403);
});

test("POST /api/scratch/summon fails closed when remote terminal root resolution fails during file-pane authorization", async () => {
  const { call, core } = await start();
  core.machines.push({
    id: "machine-vps",
    name: "vps",
    state: "connected",
    host: "vps.internal",
    version: "0.1.23",
    since_ms: null,
    why: null,
  });
  core.terminals.push({
    address: "vps/t1",
    state: "live",
    cwd: "/srv/unresolvable",
    labels: {},
  });
  core.machineLayouts.set("vps", { spaces: [] });
  // Simulate machine.exec failing for root probes (unresolvable remote terminal cwd).
  core.onExec = () => ({ code: 1, stdout: "", stderr: "probe failed" });

  const deniedRes = await call({
    target: {
      kind: "file",
      environmentId: "env-1",
      coreId: "machine-vps",
      path: "/srv/unresolvable/secret.env",
    },
  });
  expect(deniedRes.status).toBe(403);
  expect(core.runRequests).toHaveLength(0);
});

test("POST /api/scratch/promote is not exposed (promotion happens via split-pane)", async () => {
  const { call } = await start();
  const baseRef = { environmentId: "env-1", coreId: "core-1", address: "t1" };
  const res = await call({ reference: baseRef }, "/api/scratch/promote");
  expect(res.status).toBe(404);
});

test("POST /api/layout/edit split-pane automatically clears sigo.scratch when pinning a Scratch terminal (SIGO-611)", async () => {
  const { call, core, canonicalDir } = await start();
  core.layout = {
    spaces: [
      {
        id: "sp-1",
        name: "Work",
        folder: canonicalDir,
        tabs: [
          {
            id: "tab-1",
            name: "Main",
            root: { id: "pane-1", type: "block", content: { terminal: "t1" } },
          },
        ],
      },
    ],
  };

  const baseRef = { environmentId: "env-1", coreId: "core-1", address: "t1" };
  const summoned = scratchSummonReceiptSchema.parse(
    await (await call({ reference: baseRef })).json(),
  );

  // Pinning the Scratch terminal via split-pane clears sigo.scratch atomically before responding.
  const splitRes = await call(
    {
      coreId: "core-1",
      version: 1,
      intent: {
        kind: "split-pane",
        id: "11111111-1111-4111-8111-111111111111",
        spaceId: "sp-1",
        tabId: "tab-1",
        paneId: "pane-1",
        terminal: summoned.reference.address,
        direction: "right",
      },
    },
    "/api/layout/edit",
  );
  expect(splitRes.status).toBe(200);
  expect(core.labelUpdates).toEqual([
    { address: summoned.reference.address, labels: { [SCRATCH_TERMINAL_LABEL]: "" } },
  ]);
  expect(
    core.terminals.find((t) => t.address === summoned.reference.address)?.labels[
      SCRATCH_TERMINAL_LABEL
    ],
  ).toBeUndefined();

  // Next summon creates a brand-new Scratch terminal for that root.
  const next = scratchSummonReceiptSchema.parse(await (await call({ reference: baseRef })).json());
  expect(next.reference.address).not.toBe(summoned.reference.address);

  // Pinning a regular non-Scratch terminal does not emit any label update.
  core.terminals.push({ address: "t2", state: "live", cwd: canonicalDir, labels: {} });
  const regularSplitRes = await call(
    {
      coreId: "core-1",
      version: 2,
      intent: {
        kind: "split-pane",
        id: "22222222-2222-4222-8222-222222222222",
        spaceId: "sp-1",
        tabId: "tab-1",
        paneId: "pane-1",
        terminal: "t2",
        direction: "right",
      },
    },
    "/api/layout/edit",
  );
  expect(regularSplitRes.status).toBe(200);
  expect(core.labelUpdates).toHaveLength(1);
});
