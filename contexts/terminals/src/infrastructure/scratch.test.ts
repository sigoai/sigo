import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import { afterEach, expect, test } from "vitest";

import { SCRATCH_TERMINAL_LABEL } from "../contract.ts";
import { ScratchTerminals, TerminalUnavailable } from "../server.ts";

interface FakeTerminal {
  address: string;
  state: "live" | "finished";
  cwd: string;
  argv: string[];
  keep?: boolean;
  labels?: Record<string, string>;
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
  readonly runRequests: Array<{
    argv: string[];
    cwd: string | null;
    keep: boolean;
    labels: Record<string, string>;
    no_parent: boolean;
    on?: string | undefined;
  }> = [];
  readonly execRequests: Array<{
    argv: string[];
    cwd?: string | undefined;
    on?: string | undefined;
  }> = [];
  readonly removed: string[] = [];
  readonly labelUpdates: Array<{ address: string; labels: Record<string, string> }> = [];
  beforeRun: (() => Promise<void>) | undefined;
  onExec:
    | ((params: { argv: string[]; cwd?: string; on?: string }) => {
        code: number;
        stdout?: string;
        stderr?: string;
      })
    | undefined;
  #next = 10;

  constructor() {
    this.server = createServer((socket) => {
      socket.on("error", () => {});
      createInterface({ input: socket }).on("line", async (line) => {
        const { id, method, params } = JSON.parse(line);
        const reply = (result: unknown) =>
          socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
        const fail = (kind: string) =>
          socket.write(
            `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: 1, message: kind, data: { kind } } })}\n`,
          );

        if (method === "hello") {
          reply({ core: { id: "core-1" }, generation: 1 });
          return;
        }
        if (method === "terminal.list") {
          const all = Boolean(params?.all);
          reply({
            ...(this.machines.length > 0 && { machines: this.machines }),
            terminals: all
              ? this.terminals
              : this.terminals.filter((terminal) => terminal.state === "live"),
          });
          return;
        }
        if (method === "machine.exec") {
          this.execRequests.push({
            argv: params.argv,
            cwd: params.cwd,
            on: params.on,
          });
          const outcome = this.onExec?.(params) ?? { code: 1, stdout: "", stderr: "" };
          reply({
            code: outcome.code,
            stdout: Buffer.from(outcome.stdout ?? "", "utf8").toString("base64"),
            stderr: Buffer.from(outcome.stderr ?? "", "utf8").toString("base64"),
            timed_out: false,
            truncated: false,
          });
          return;
        }
        const terminal = this.terminals.find(({ address }) => address === params?.terminal);
        if (method === "terminal.get") {
          if (!terminal) return fail("not_found");
          reply({
            address: terminal.address,
            state: terminal.state,
            cwd: terminal.cwd,
            argv: terminal.argv,
            name: null,
            labels: terminal.labels ?? {},
            keep: terminal.keep ?? false,
          });
          return;
        }
        if (method === "terminal.run") {
          const hook = this.beforeRun;
          this.beforeRun = undefined;
          await hook?.();
          const bare = `s${this.#next++}`;
          const address = params.on ? `${params.on}/${bare}` : bare;
          this.runRequests.push({
            argv: params.argv,
            cwd: params.cwd,
            keep: params.keep,
            labels: params.labels ?? {},
            no_parent: params.no_parent,
            on: params.on,
          });
          this.terminals.push({
            address,
            state: "live",
            cwd: params.cwd,
            argv: params.argv,
            keep: params.keep,
            labels: params.labels ?? {},
          });
          reply({ address });
          return;
        }
        if (method === "terminal.kill") {
          if (!terminal) return fail("not_found");
          terminal.state = "finished";
          reply({ ...terminal });
          return;
        }
        if (method === "terminal.rm") {
          if (!terminal) return fail("not_found");
          this.removed.push(terminal.address);
          this.terminals = this.terminals.filter((item) => item !== terminal);
          reply({ removed: terminal.address });
          return;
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
          reply({ labels: next });
          return;
        }
        fail("unsupported");
      });
    });
  }
}

function git(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: "pipe",
  });
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

async function setupFixture() {
  const root = mkdtempSync(join(tmpdir(), "sigo-scratch-server-"));
  const repoDir = join(root, "repo-main");
  const subDir = join(repoDir, "packages", "nested");
  const worktreeDir = join(root, "repo-feature");
  const plainDir = join(root, "plain-folder");
  mkdirSync(subDir, { recursive: true });
  mkdirSync(plainDir, { recursive: true });

  git(repoDir, ["init", "-b", "main"]);
  writeFileSync(join(repoDir, "README.md"), "# test\n");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-m", "initial"]);
  git(repoDir, ["worktree", "add", "-b", "feature", worktreeDir]);

  const socket = join(root, "core.sock");
  const core = new FakeCore();
  core.server.listen(socket);
  await once(core.server, "listening");
  cleanups.push(() => {
    core.server.close();
    rmSync(root, { recursive: true, force: true });
  });

  const coreSessions = new CoreSessions([socket]);
  const scratches = new ScratchTerminals(coreSessions, "env-1");
  return {
    core,
    coreSessions,
    scratches,
    repoRoot: realpathSync(repoDir),
    subDir: realpathSync(subDir),
    worktreeRoot: realpathSync(worktreeDir),
    plainDir: realpathSync(plainDir),
  };
}

test("summon reuses the same Scratch terminal for the same Git worktree root", async () => {
  const { core, scratches, repoRoot, subDir } = await setupFixture();
  core.terminals.push(
    { address: "t1", state: "live", cwd: subDir, argv: ["/bin/sh"] },
    { address: "t2", state: "live", cwd: repoRoot, argv: ["/bin/sh"] },
  );

  const first = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  const second = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t2" },
    AbortSignal.timeout(5000),
  );

  expect(first.reference).toEqual(second.reference);
  expect(first.root).toBe(repoRoot);
  expect(first.name).toBe(basename(repoRoot));
  expect(core.runRequests).toHaveLength(1);
  expect(core.runRequests[0]).toMatchObject({
    cwd: repoRoot,
    keep: true,
    no_parent: true,
    labels: { [SCRATCH_TERMINAL_LABEL]: repoRoot },
  });
  expect(core.runRequests[0]?.argv.at(-1)).toBe("-l");
});

test("summon creates distinct Scratch terminals for separate linked Git worktrees", async () => {
  const { core, scratches, repoRoot, worktreeRoot } = await setupFixture();
  core.terminals.push(
    { address: "t1", state: "live", cwd: repoRoot, argv: ["/bin/sh"] },
    { address: "t2", state: "live", cwd: worktreeRoot, argv: ["/bin/sh"] },
  );

  const mainScratch = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  const featureScratch = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t2" },
    AbortSignal.timeout(5000),
  );

  expect(mainScratch.root).toBe(repoRoot);
  expect(featureScratch.root).toBe(worktreeRoot);
  expect(mainScratch.reference.address).not.toBe(featureScratch.reference.address);
  expect(core.runRequests).toHaveLength(2);
});

test("summon falls back to canonical cwd outside a Git repository", async () => {
  const { core, scratches, plainDir } = await setupFixture();
  core.terminals.push({ address: "t1", state: "live", cwd: plainDir, argv: ["/bin/sh"] });

  const receipt = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );

  expect(receipt.root).toBe(plainDir);
  expect(receipt.name).toBe(basename(plainDir));
  expect(core.runRequests).toHaveLength(1);
  expect(core.runRequests[0]?.cwd).toBe(plainDir);
  expect(core.runRequests[0]?.labels).toEqual({ [SCRATCH_TERMINAL_LABEL]: plainDir });
});

test("concurrent summons for the same root serialize and return one terminal", async () => {
  const { core, scratches, repoRoot } = await setupFixture();
  core.terminals.push({ address: "t1", state: "live", cwd: repoRoot, argv: ["/bin/sh"] });

  let releaseRun!: () => void;
  const runBlocked = new Promise<void>((resolve) => {
    releaseRun = resolve;
  });
  let runEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    runEntered = resolve;
  });
  core.beforeRun = async () => {
    runEntered();
    await runBlocked;
  };

  const first = scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  await entered;
  const second = scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  releaseRun();

  const [a, b] = await Promise.all([first, second]);
  expect(a).toEqual(b);
  expect(core.runRequests).toHaveLength(1);
});

test("summon replaces a finished Scratch terminal with a fresh live one", async () => {
  const { core, scratches, repoRoot } = await setupFixture();
  core.terminals.push(
    { address: "t1", state: "live", cwd: repoRoot, argv: ["/bin/sh"] },
    {
      address: "s-old",
      state: "finished",
      cwd: repoRoot,
      argv: ["/bin/zsh", "-l"],
      keep: true,
      labels: { [SCRATCH_TERMINAL_LABEL]: repoRoot },
    },
  );

  const receipt = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );

  expect(core.removed).toContain("s-old");
  expect(receipt.reference.address).not.toBe("s-old");
  expect(core.runRequests).toHaveLength(1);
});

test("summon rejects unknown terminal or mismatched environment with TerminalUnavailable", async () => {
  const { scratches } = await setupFixture();
  await expect(
    scratches.summon(
      { environmentId: "wrong-env", coreId: "core-1", address: "t1" },
      AbortSignal.timeout(5000),
    ),
  ).rejects.toBeInstanceOf(TerminalUnavailable);
  await expect(
    scratches.summon(
      { environmentId: "env-1", coreId: "core-1", address: "missing" },
      AbortSignal.timeout(5000),
    ),
  ).rejects.toBeInstanceOf(TerminalUnavailable);
});

test("summon on a connected remote machine target resolves Git root and creates Scratch on that target", async () => {
  const { core, scratches } = await setupFixture();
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
    cwd: "/srv/app/packages/api",
    argv: ["/bin/bash"],
  });
  core.onExec = ({ argv }) => {
    if (argv[0] === "git") return { code: 0, stdout: "/srv/app\n" };
    if (argv[0] === "sh") return { code: 0, stdout: "/srv/app\n" };
    return { code: 1 };
  };

  const first = await scratches.summon(
    { environmentId: "env-1", coreId: "machine-vps", address: "t1" },
    AbortSignal.timeout(5000),
  );
  const second = await scratches.summon(
    { environmentId: "env-1", coreId: "machine-vps", address: "t1" },
    AbortSignal.timeout(5000),
  );

  expect(first).toEqual(second);
  expect(first.reference.coreId).toBe("machine-vps");
  expect(first.root).toBe("/srv/app");
  expect(first.name).toBe("app");
  expect(core.execRequests.every((req) => req.on === "vps")).toBe(true);
  expect(core.runRequests).toHaveLength(1);
  expect(core.runRequests[0]).toMatchObject({
    on: "vps",
    argv: [],
    cwd: "/srv/app",
    keep: true,
    no_parent: true,
    labels: { [SCRATCH_TERMINAL_LABEL]: "/srv/app" },
  });
});

test("summon on a remote machine target falls back to canonical cwd outside a Git repository", async () => {
  const { core, scratches } = await setupFixture();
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
    address: "vps/t2",
    state: "live",
    cwd: "/var/log/plain-dir",
    argv: ["/bin/bash"],
  });
  core.onExec = ({ argv }) => {
    if (argv[0] === "git") return { code: 128, stderr: "not a git repository" };
    if (argv[0] === "sh") return { code: 0, stdout: "/var/log/plain-dir\n" };
    return { code: 1 };
  };

  const receipt = await scratches.summon(
    { environmentId: "env-1", coreId: "machine-vps", address: "t2" },
    AbortSignal.timeout(5000),
  );

  expect(receipt.reference.coreId).toBe("machine-vps");
  expect(receipt.root).toBe("/var/log/plain-dir");
  expect(receipt.name).toBe("plain-dir");
  expect(core.runRequests).toHaveLength(1);
  expect(core.runRequests[0]).toMatchObject({
    on: "vps",
    argv: [],
    cwd: "/var/log/plain-dir",
    labels: { [SCRATCH_TERMINAL_LABEL]: "/var/log/plain-dir" },
  });
});

test("summonForCwd rejects disconnected remote machine targets with TerminalUnavailable", async () => {
  const { core, coreSessions, scratches } = await setupFixture();
  core.machines.push({
    id: "machine-down",
    name: "down",
    state: "unreachable",
    host: "down.internal",
    version: "0.1.23",
    since_ms: 1000,
    why: "ssh",
  });
  const remote = await coreSessions.find("machine-down", AbortSignal.timeout(5000));
  expect(remote).toBeDefined();
  if (!remote) throw new Error("Expected remote machine session");

  await expect(
    scratches.summonForCwd(remote, "/srv/app", AbortSignal.timeout(5000)),
  ).rejects.toBeInstanceOf(TerminalUnavailable);
});

test("remove deletes a finished Scratch terminal and lets next summon create a fresh shell (SIGO-611)", async () => {
  const { core, scratches, repoRoot } = await setupFixture();
  core.terminals.push({ address: "t1", state: "live", cwd: repoRoot, argv: ["/bin/sh"] });

  const first = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  const scratchRecord = core.terminals.find((t) => t.address === first.reference.address);
  expect(scratchRecord).toBeDefined();
  if (scratchRecord) scratchRecord.state = "finished";

  await scratches.remove(first.reference, AbortSignal.timeout(5000));

  expect(core.removed).toContain(first.reference.address);
  expect(core.terminals.some((t) => t.address === first.reference.address)).toBe(false);

  const second = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  expect(second.reference.address).not.toBe(first.reference.address);
  expect(second.root).toBe(repoRoot);
  expect(core.runRequests).toHaveLength(2);
});

test("remove refuses to delete non-Scratch terminals or unknown references (SIGO-611)", async () => {
  const { core, scratches, repoRoot } = await setupFixture();
  core.terminals.push({ address: "t1", state: "live", cwd: repoRoot, argv: ["/bin/sh"] });

  await expect(
    scratches.remove(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      AbortSignal.timeout(5000),
    ),
  ).rejects.toBeInstanceOf(TerminalUnavailable);
  expect(core.removed).toEqual([]);
  expect(core.terminals.find((t) => t.address === "t1")?.state).toBe("live");

  await expect(
    scratches.remove(
      { environmentId: "env-1", coreId: "core-1", address: "missing" },
      AbortSignal.timeout(5000),
    ),
  ).rejects.toBeInstanceOf(TerminalUnavailable);
  await expect(
    scratches.remove(
      { environmentId: "wrong-env", coreId: "core-1", address: "t1" },
      AbortSignal.timeout(5000),
    ),
  ).rejects.toBeInstanceOf(TerminalUnavailable);
});

test("clearScratchLabel removes sigo.scratch idempotently so next summon spawns a new Scratch (SIGO-611)", async () => {
  const { core, coreSessions, scratches, repoRoot } = await setupFixture();
  core.terminals.push({ address: "t1", state: "live", cwd: repoRoot, argv: ["/bin/sh"] });

  const first = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  const coreSession = await coreSessions.find("core-1", AbortSignal.timeout(5000));
  expect(coreSession).toBeDefined();
  if (!coreSession) throw new Error("Expected local core session");

  await expect(
    scratches.clearScratchLabel(coreSession, first.reference.address, AbortSignal.timeout(5000)),
  ).resolves.toBe(true);
  expect(core.labelUpdates).toEqual([
    { address: first.reference.address, labels: { [SCRATCH_TERMINAL_LABEL]: "" } },
  ]);
  const promoted = core.terminals.find((t) => t.address === first.reference.address);
  expect(promoted?.state).toBe("live");
  expect(promoted?.labels?.[SCRATCH_TERMINAL_LABEL]).toBeUndefined();

  // Calling clearScratchLabel a second time is idempotent and does not issue another label write.
  await expect(
    scratches.clearScratchLabel(coreSession, first.reference.address, AbortSignal.timeout(5000)),
  ).resolves.toBe(false);
  expect(core.labelUpdates).toHaveLength(1);

  // Next summon for the same root creates a brand-new Scratch while keeping the promoted terminal live.
  const second = await scratches.summon(
    { environmentId: "env-1", coreId: "core-1", address: "t1" },
    AbortSignal.timeout(5000),
  );
  expect(second.reference.address).not.toBe(first.reference.address);
  expect(core.terminals.find((t) => t.address === first.reference.address)?.state).toBe("live");
  expect(
    core.terminals.find((t) => t.address === second.reference.address)?.labels?.[
      SCRATCH_TERMINAL_LABEL
    ],
  ).toBe(repoRoot);
});
