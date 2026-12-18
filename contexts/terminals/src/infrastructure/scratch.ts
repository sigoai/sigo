import { realpath, stat } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, posix } from "node:path";

import {
  buildHardenedReadOnlyGitArgs,
  createReadOnlyGitRunner,
  GIT_HARDENING_ENV,
  type CoreMachineTarget,
  type CoreSession,
  type CoreSessions,
  type ReadOnlyGitRunner,
} from "@sigo/environment/server";
import { z } from "zod";

import {
  SCRATCH_TERMINAL_LABEL,
  type ScratchSummonReceipt,
  type TerminalReference,
} from "../contract.ts";
import { TerminalUnavailable } from "./core-directory.ts";

/** Timeout for finding or creating a Scratch terminal on core; independent of a single caller abort so coalesced callers never orphan a terminal. */
const SCRATCH_SUMMON_TIMEOUT_MS = 15_000;
/** Timeout for remote machine exec probes when resolving a Files root. */
const REMOTE_PROBE_TIMEOUT_SECONDS = 5;
/** Timeout for cleaning up a finished Scratch terminal before launching a fresh one. */
const SCRATCH_CLEANUP_TIMEOUT_MS = 10_000;

export interface ResolvedScratchRoot {
  readonly rootPath: string;
  readonly name: string;
}

export type ScratchRootResolver = (
  core: CoreSession,
  cwd: string,
  signal: AbortSignal,
) => Promise<ResolvedScratchRoot>;

export interface ScratchTerminalsOptions {
  /** Override Files root resolution (defaults to Git top-level or canonicalized cwd on the target core). */
  readonly resolveRoot?: ScratchRootResolver | undefined;
  /** Override local read-only Git runner (used in tests). */
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
  /** Override local login shell resolution (used in tests). */
  readonly loginShell?: (() => string) | undefined;
}

const terminalCwdSchema = z.object({
  cwd: z.string().min(1).max(4096).nullish(),
  foreground: z.object({ cwd: z.string().min(1).max(4096).nullish() }).nullish(),
});

const terminalLabelsSchema = z.object({
  labels: z.record(z.string(), z.string()).optional(),
});

const directoryRecordSchema = z.object({
  address: z.string().min(1),
  state: z.enum(["live", "finished"]),
  cwd: z.string().min(1).max(4096).nullish(),
  foreground: z.object({ cwd: z.string().min(1).max(4096).nullish() }).nullish(),
  labels: z.record(z.string(), z.string()).optional(),
});

const directoryArraySchema = z.array(directoryRecordSchema);
const directoryEnvelopeSchema = z.object({
  terminals: directoryArraySchema.optional(),
});

function defaultLoginShell(): string {
  try {
    const { shell } = userInfo();
    if (shell) return shell;
  } catch {
    // Some system accounts have no passwd entry; fall back to environment variables.
  }
  return process.env.SHELL || "/bin/sh";
}

function remoteBaseName(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  if (!normalized) return path;
  const base = posix.basename(normalized.replaceAll("\\", "/"));
  return base || normalized;
}

function normalizeRemotePath(raw: string): string {
  const trimmed = raw.trim().replace(/\r\n?/g, "");
  if (trimmed.length > 1 && /[\\/]$/.test(trimmed)) return trimmed.replace(/[\\/]+$/, "");
  return trimmed;
}

async function resolveRemotePosixCanonicalPath(
  machine: CoreMachineTarget,
  targetPath: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const result = await machine
    .exec(
      {
        argv: ["sh", "-c", 'cd -P -- "$1" && pwd -P', "--", targetPath],
        timeoutSeconds: REMOTE_PROBE_TIMEOUT_SECONDS,
      },
      signal,
    )
    .catch(() => undefined);
  if (!result || result.code !== 0) return undefined;
  const resolved = normalizeRemotePath(result.stdout.toString("utf8"));
  return resolved || undefined;
}

async function resolveRemoteRoot(
  machine: CoreMachineTarget,
  cwd: string,
  signal: AbortSignal,
): Promise<ResolvedScratchRoot> {
  const gitArgs = buildHardenedReadOnlyGitArgs(["rev-parse", "--show-toplevel"]);
  if (gitArgs.ok) {
    const topLevel = await machine
      .exec(
        {
          argv: ["git", ...gitArgs.args],
          cwd,
          env: GIT_HARDENING_ENV,
          timeoutSeconds: REMOTE_PROBE_TIMEOUT_SECONDS,
        },
        signal,
      )
      .catch(() => undefined);
    const stdout =
      topLevel?.code === 0 ? normalizeRemotePath(topLevel.stdout.toString("utf8")) : "";
    if (stdout) {
      const rootPath = (await resolveRemotePosixCanonicalPath(machine, stdout, signal)) ?? stdout;
      return { rootPath, name: remoteBaseName(rootPath) };
    }
  }
  const canonicalCwd = await resolveRemotePosixCanonicalPath(machine, cwd, signal);
  if (canonicalCwd) return { rootPath: canonicalCwd, name: remoteBaseName(canonicalCwd) };
  const dirCheck = await machine
    .exec({ argv: ["test", "-d", cwd], timeoutSeconds: REMOTE_PROBE_TIMEOUT_SECONDS }, signal)
    .catch(() => undefined);
  if (dirCheck && dirCheck.code !== 0) throw new TerminalUnavailable();
  const fallback = normalizeRemotePath(cwd);
  return { rootPath: fallback, name: remoteBaseName(fallback) };
}

async function resolveLocalRoot(
  git: ReadOnlyGitRunner,
  cwd: string,
  signal: AbortSignal,
): Promise<ResolvedScratchRoot> {
  let realCwd: string;
  try {
    realCwd = await realpath(cwd);
    const info = await stat(realCwd);
    if (!info.isDirectory()) throw new TerminalUnavailable();
  } catch (error) {
    if (error instanceof TerminalUnavailable) throw error;
    throw new TerminalUnavailable();
  }

  const topLevel = await git.run(["rev-parse", "--show-toplevel"], realCwd, { signal });
  if (topLevel.ok) {
    const trimmed = topLevel.stdout.trim();
    if (trimmed.length > 0) {
      const rootReal = await realpath(trimmed).catch(() => trimmed);
      return { rootPath: rootReal, name: basename(rootReal) || rootReal };
    }
  }
  return { rootPath: realCwd, name: basename(realCwd) || realCwd };
}

async function resolveTerminalCwd(
  core: CoreSession,
  address: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const facts = terminalCwdSchema.safeParse(
    await core.terminal(address, signal).catch(() => undefined),
  );
  const direct = facts.data?.foreground?.cwd ?? facts.data?.cwd;
  if (direct) return direct;

  const cached = directoryEnvelopeSchema.safeParse(core.directory);
  const listed = cached.data?.terminals?.find((terminal) => terminal.address === address);
  return listed?.foreground?.cwd ?? listed?.cwd ?? undefined;
}

function assertCoreAvailable(core: CoreSession): void {
  if (
    core.machine &&
    (core.machine.state !== "connected" || core.machine.targetStatus?.state === "identity_mismatch")
  ) {
    throw new TerminalUnavailable();
  }
}

async function readTerminalLabels(
  core: CoreSession,
  address: string,
  signal: AbortSignal,
): Promise<Record<string, string> | undefined> {
  const raw = await core.terminal(address, signal);
  if (raw === undefined) return undefined;
  const parsed = terminalLabelsSchema.safeParse(raw);
  return parsed.success ? (parsed.data.labels ?? {}) : {};
}

/**
 * Coordinates per-`(coreId, canonicalRoot)` Scratch terminals (Decision 0113).
 * Concurrent summons targeting the same Files root serialize onto a single in-flight lookup/launch so every device converges on one terminal.
 */
export class ScratchTerminals {
  readonly #coreSessions: CoreSessions;
  readonly #environmentId: string;
  readonly #resolveRoot: ScratchRootResolver;
  readonly #loginShell: () => string;
  readonly #inFlight = new Map<string, Promise<ScratchSummonReceipt>>();

  constructor(
    coreSessions: CoreSessions,
    environmentId: string,
    options: ScratchTerminalsOptions = {},
  ) {
    this.#coreSessions = coreSessions;
    this.#environmentId = environmentId;
    const git = options.gitRunner ?? createReadOnlyGitRunner();
    this.#resolveRoot =
      options.resolveRoot ??
      ((core, cwd, signal) =>
        core.machine
          ? resolveRemoteRoot(core.machine, cwd, signal)
          : resolveLocalRoot(git, cwd, signal));
    this.#loginShell = options.loginShell ?? defaultLoginShell;
  }

  /** Find or create the Scratch terminal for the focused terminal's Files root. */
  async summon(reference: TerminalReference, signal: AbortSignal): Promise<ScratchSummonReceipt> {
    const core = await this.#findCore(reference, signal);
    const cwd = await resolveTerminalCwd(core, reference.terminalId, signal);
    if (!cwd) throw new TerminalUnavailable();
    return this.summonForCwd(core, cwd, signal);
  }

  /**
   * Remove a Scratch terminal from core (`terminal.kill` + `terminal.rm`).
   * Rejects terminals that do not carry the `sigo.scratch` label so arbitrary terminals cannot be removed through this endpoint.
   */
  async remove(reference: TerminalReference, signal: AbortSignal): Promise<void> {
    const core = await this.#findCore(reference, signal);
    const labels = await readTerminalLabels(core, reference.terminalId, signal);
    if (!labels?.[SCRATCH_TERMINAL_LABEL]) throw new TerminalUnavailable();
    await core.kill(reference.terminalId, signal);
  }

  /**
   * Clear `sigo.scratch` on `address` if it is currently labeled as a Scratch terminal.
   * Used when `split-pane` pins a Scratch terminal into the layout so it immediately becomes an ordinary pane.
   */
  async clearScratchLabel(
    core: CoreSession,
    address: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    assertCoreAvailable(core);
    const labels = await readTerminalLabels(core, address, signal);
    if (!labels?.[SCRATCH_TERMINAL_LABEL]) return false;
    await core.label(address, { [SCRATCH_TERMINAL_LABEL]: "" }, signal);
    return true;
  }

  async #findCore(reference: TerminalReference, signal: AbortSignal): Promise<CoreSession> {
    if (reference.environmentId !== this.#environmentId) throw new TerminalUnavailable();
    const core = await this.#coreSessions.find(reference.coreId, signal);
    if (!core) throw new TerminalUnavailable();
    assertCoreAvailable(core);
    return core;
  }

  /**
   * Find or create the Scratch terminal for an already-authorized directory on `core`.
   * Exported as a seam for File pane and empty-tab Space targets.
   */
  async summonForCwd(
    core: CoreSession,
    cwd: string,
    signal: AbortSignal,
  ): Promise<ScratchSummonReceipt> {
    signal.throwIfAborted();
    assertCoreAvailable(core);
    const resolved = await this.#resolveRoot(core, cwd, signal);
    const key = JSON.stringify([core.coreId, resolved.rootPath]);
    const existing = this.#inFlight.get(key);
    if (existing) return existing;

    const started = this.#summonResolved(core, resolved).finally(() => {
      if (this.#inFlight.get(key) === started) this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, started);
    return started;
  }

  async #summonResolved(
    core: CoreSession,
    resolved: ResolvedScratchRoot,
  ): Promise<ScratchSummonReceipt> {
    const signal = AbortSignal.timeout(SCRATCH_SUMMON_TIMEOUT_MS);
    const rawDirectory = await core.readDirectory(signal, { finished: true });
    const parsed = directoryArraySchema.safeParse(rawDirectory);
    const terminals = parsed.success ? parsed.data : [];

    const matches = terminals.filter(
      (terminal) => terminal.labels?.[SCRATCH_TERMINAL_LABEL] === resolved.rootPath,
    );
    const live = matches.find((terminal) => terminal.state === "live");
    if (live) {
      return {
        reference: {
          environmentId: this.#environmentId,
          coreId: core.coreId,
          terminalId: live.address,
        },
        root: resolved.rootPath,
        name: resolved.name,
      };
    }

    for (const finished of matches) {
      if (finished.state === "finished") {
        // Best-effort cleanup of exited Scratch records before starting a fresh one.
        await core
          .kill(finished.address, AbortSignal.timeout(SCRATCH_CLEANUP_TIMEOUT_MS))
          .catch(() => undefined);
      }
    }

    const address = await core.run(
      {
        // Empty argv asks the remote core to launch its own login shell.
        argv: core.machine ? [] : [this.#loginShell(), "-l"],
        cwd: resolved.rootPath,
        name: null,
        labels: { [SCRATCH_TERMINAL_LABEL]: resolved.rootPath },
        keep: true,
      },
      signal,
    );

    return {
      reference: {
        environmentId: this.#environmentId,
        coreId: core.coreId,
        terminalId: address,
      },
      root: resolved.rootPath,
      name: resolved.name,
    };
  }
}
