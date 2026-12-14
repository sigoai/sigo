import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readlink,
  rename,
  rm,
  symlink,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { missing } from "./daemon-registration.ts";
import { CliFailure } from "./output.ts";
import { activateWithFullRestart } from "./runtime-cutover.ts";
import {
  compareRuntimeVersions,
  runtimeArtifactPath,
  runtimeVersionSchema,
  verifyRuntimeManifest,
  type RuntimeArtifact,
} from "./runtime-manifest.ts";
import type { MigrationRehearsalResult } from "./runtime-migration-rehearsal.ts";
import { currentRuntime, runtimeStore } from "./runtime-store.ts";

export interface RuntimeUpdateOptions {
  readonly home: string;
  readonly origin: URL;
  readonly key: string;
  readonly verifyPlatform: (file: string) => Promise<void>;
  readonly confirm?: (version: string) => Promise<void>;
  /** Rehearse store migrations on a copy before switching `current` to the staged candidate. */
  readonly rehearse?: (candidateExecutable: string) => Promise<MigrationRehearsalResult>;
  /** Full Host daemon restart cutover with automatic rollback on candidate failure. */
  readonly restartAndConfirm?: (version: string) => Promise<void>;
  readonly bundledExecutable?: string;
  readonly minimumVersion?: string;
}

async function* readDownload(response: Response, limit: number) {
  if (!response.ok || !response.body) throw new Error("The Sigo release could not be downloaded.");
  let received = 0;
  const stream = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) return;
      received += value.byteLength;
      if (received > limit) throw new Error("The Sigo release exceeds its expected size.");
      yield value;
    }
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
}

function fetchRelease(url: URL, timeout: number) {
  return fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeout) });
}

async function readManifest(origin: URL, key: string) {
  const response = await fetchRelease(new URL("/cli/latest.json", origin), 15_000);
  const parts: Uint8Array[] = [];
  for await (const chunk of readDownload(response, 10_000)) parts.push(chunk);
  return verifyRuntimeManifest(JSON.parse(Buffer.concat(parts).toString("utf8")), key);
}

async function privateDirectory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0)
    throw new Error("The Sigo runtime directory must be private to this user.");
}

async function pointer(path: string): Promise<string | undefined> {
  try {
    return await readlink(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

async function checkArtifact(path: string, artifact: RuntimeArtifact, bundled = false) {
  const info = await lstat(path);
  if (!info.isFile() || (!bundled && info.uid !== process.getuid?.()) || (info.mode & 0o022) !== 0)
    throw new Error("The staged Sigo runtime is invalid.");
  if (info.size !== artifact.bytes) throw new Error("The Sigo runtime size did not match.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== artifact.sha256)
    throw new Error("The Sigo runtime digest did not match.");
}

/** Authenticate the versioned release artifact before a distribution channel can execute it. */
export async function verifyBundledRuntimeRelease(
  path: string,
  manifest: unknown,
  key: string,
  version: string,
) {
  const release = verifyRuntimeManifest(manifest, key);
  if (release.version !== runtimeVersionSchema.parse(version))
    throw new Error("The signed Sigo release does not match the requested version.");
  const artifact = release.artifacts.find(
    ({ platform, arch }) => platform === process.platform && arch === process.arch,
  );
  if (!artifact) throw new Error("This Sigo release does not support this platform.");
  await checkArtifact(path, artifact, true);
}

interface StageOptions {
  readonly origin?: URL;
  readonly verifyPlatform: (file: string) => Promise<void>;
  readonly bundledExecutable?: string;
}

async function writeArtifact(
  file: string,
  release: { version: string },
  artifact: RuntimeArtifact,
  options: StageOptions,
) {
  const bundled = options.bundledExecutable;
  const local =
    bundled &&
    (await checkArtifact(bundled, artifact, true).then(
      () => true,
      () => false,
    ));
  if (!local && !options.origin)
    throw new Error("The bundled Sigo runtime changed during installation.");
  const source = local
    ? createReadStream(bundled)
    : readDownload(
        await fetchRelease(
          new URL(runtimeArtifactPath(release.version, artifact), options.origin),
          180_000,
        ),
        artifact.bytes,
      );
  const output = await open(file, "wx", 0o600);
  try {
    for await (const chunk of source) await output.writeFile(chunk);
  } finally {
    await output.close();
  }
  await checkArtifact(file, artifact);
  await chmod(file, 0o500);
  await options.verifyPlatform(file);
}

async function stageArtifact(
  versions: string,
  scratch: string,
  release: { version: string },
  artifact: RuntimeArtifact,
  options: StageOptions,
) {
  const target = join(versions, release.version);
  const exists = await lstat(target).then(
    (info) => {
      if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0)
        throw new Error("The staged Sigo runtime directory is invalid.");
      return true;
    },
    (error: unknown) => {
      if (!missing(error)) throw error;
      return false;
    },
  );
  if (exists) {
    const executable = join(target, "sigo");
    await checkArtifact(executable, artifact);
    await options.verifyPlatform(executable);
    return;
  }
  const staging = join(scratch, "release");
  await mkdir(staging, { mode: 0o700 });
  await writeArtifact(join(staging, "sigo"), release, artifact, options);
  await rename(staging, target);
}

async function swapPointer(scratch: string, target: string, current: string) {
  const swap = join(scratch, "current");
  await symlink(target, swap);
  await rename(swap, current);
}

async function claimStore(lock: DatabaseSync) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      lock.exec("BEGIN IMMEDIATE");
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("errcode" in error) ||
        typeof error.errcode !== "number" ||
        ![5, 6].includes(error.errcode & 0xff)
      )
        throw error;
      if (Date.now() >= deadline)
        throw new Error("Another Sigo runtime update is still running.", { cause: error });
      await delay(100);
    }
  }
}

async function withRuntimeStore<T>(
  home: string,
  run: (root: string, versions: string, scratch: string) => Promise<T>,
): Promise<T> {
  const root = runtimeStore(home);
  const versions = join(root, "versions");
  for (const path of [dirname(root), root, versions]) await privateDirectory(path);
  using lock = new DatabaseSync(join(root, "update.lock"));
  lock.exec("PRAGMA busy_timeout = 0");
  await claimStore(lock);
  const pending = join(root, "pending");
  const abandoned = await pointer(pending);
  if (abandoned !== undefined) {
    await unlink(pending);
    if (/^\.update-[A-Za-z0-9]+$/.test(abandoned))
      await rm(join(root, abandoned), { recursive: true, force: true });
  }
  const scratch = await mkdtemp(join(root, ".update-"));
  try {
    return await run(root, versions, scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The Host daemon exited or restarted before it could confirm a candidate release. */
export class RuntimeConfirmationUnavailable extends Error {
  constructor() {
    super("The Host daemon stopped before it confirmed the Sigo release.");
  }
}

async function confirmCandidate(
  root: string,
  scratch: string,
  target: string,
  confirm: (version: string) => Promise<void>,
) {
  using owner = new DatabaseSync(join(scratch, "owner.lock"));
  owner.exec("BEGIN IMMEDIATE");
  await symlink(join(root, target), join(scratch, "candidate"));
  const pending = join(root, "pending");
  await swapPointer(scratch, basename(scratch), pending);
  let confirmed = true;
  try {
    await confirm(basename(target));
  } catch (error) {
    // A daemon that is no longer serving cannot activate anything. The next start selects current.
    if (!(error instanceof RuntimeConfirmationUnavailable)) throw error;
    confirmed = false;
  } finally {
    await unlink(pending);
  }
  await swapPointer(scratch, target, join(root, "current"));
  return confirmed;
}

async function activate(
  root: string,
  scratch: string,
  target: string,
  previous: string | undefined,
  options: {
    readonly confirm?: ((version: string) => Promise<void>) | undefined;
    readonly restartAndConfirm?: ((version: string) => Promise<void>) | undefined;
  },
) {
  if (options.restartAndConfirm) {
    return activateWithFullRestart({
      root,
      scratch,
      target,
      previous,
      restartAndConfirm: options.restartAndConfirm,
    });
  }
  if (options.confirm) return confirmCandidate(root, scratch, target, options.confirm);
  await swapPointer(scratch, target, join(root, "current"));
  return false;
}

/** Read the selected version, or undefined when the store has no usable selection to preserve. */
async function installedVersion(home: string, current: string): Promise<string | undefined> {
  if ((await pointer(current)) === undefined) return undefined;
  try {
    const parsed = runtimeVersionSchema.safeParse(basename(dirname(await currentRuntime(home))));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    if (error instanceof CliFailure) return undefined;
    throw error;
  }
}

export interface RuntimeInstallResult {
  readonly version: string;
  readonly changed: boolean;
  /** A serving Host daemon confirmed that it runs this release. */
  readonly active: boolean;
  /** Separate duration of store migration rehearsal when performed (ADR-0067). */
  readonly migrationDurationMs?: number;
}

export async function installRuntimeRelease(
  options: RuntimeUpdateOptions,
): Promise<RuntimeInstallResult> {
  const { home, key, origin, confirm, rehearse, restartAndConfirm } = options;
  const release = await readManifest(origin, key);
  const artifact = release.artifacts.find(
    ({ platform, arch }) => platform === process.platform && arch === process.arch,
  );
  if (!artifact) throw new Error("This Sigo release does not support this platform.");
  if (options.minimumVersion && compareRuntimeVersions(release.version, options.minimumVersion) < 0)
    throw new Error("The signed release is older than this Sigo CLI.");

  return withRuntimeStore(home, async (root, versions, scratch) => {
    const current = join(root, "current");
    const previous = await pointer(current);
    if (previous !== undefined) {
      const selected = await currentRuntime(home);
      const version = runtimeVersionSchema.safeParse(basename(dirname(selected)));
      if (version.success && compareRuntimeVersions(release.version, version.data) < 0)
        throw new Error("The signed release is older than the installed Sigo runtime.");
    }
    const target = join("versions", release.version);
    const changed = previous !== target;
    await stageArtifact(versions, scratch, release, artifact, options);
    const rehearsal = changed
      ? await rehearse?.(join(versions, release.version, "sigo"))
      : undefined;
    if (changed) {
      const active = await activate(root, scratch, target, previous, {
        confirm,
        restartAndConfirm,
      });
      return {
        version: release.version,
        changed,
        active,
        ...(rehearsal !== undefined && { migrationDurationMs: rehearsal.durationMs }),
      };
    }
    if (restartAndConfirm) await restartAndConfirm(release.version);
    else await confirm?.(release.version);
    return {
      version: release.version,
      changed,
      active: restartAndConfirm !== undefined || confirm !== undefined,
    };
  });
}

async function describeExecutable(executable: string): Promise<RuntimeArtifact> {
  const info = await lstat(executable);
  if (!info.isFile() || (info.mode & 0o022) !== 0)
    throw new Error("The installer runtime must be a protected executable.");
  const { platform, arch } = process;
  if ((platform !== "darwin" && platform !== "linux") || (arch !== "arm64" && arch !== "x64"))
    throw new Error("This Sigo installer does not support this platform.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  return { bytes: info.size, sha256: hash.digest("hex"), platform, arch };
}

export interface BundledRuntimeOptions {
  readonly home: string;
  /** An executable the distribution channel has already authenticated. */
  readonly executable: string;
  readonly version: string;
  readonly verifyPlatform: (file: string) => Promise<void>;
  /** Confirms a hot upgrade with the serving Host daemon, when one is serving. */
  readonly confirm?: (version: string) => Promise<void>;
  readonly rehearse?: (candidateExecutable: string) => Promise<MigrationRehearsalResult>;
  readonly restartAndConfirm?: (version: string) => Promise<void>;
}

/**
 * Converge the runtime store to at least the release an installer delivers. A newer selection is
 * kept, and a missing or broken selection is repaired, so an installer can never leave the Host
 * daemon on an older runtime than the one it ships.
 */
export async function installBundledRuntime(
  options: BundledRuntimeOptions,
): Promise<RuntimeInstallResult> {
  const { home, executable, verifyPlatform, confirm, rehearse, restartAndConfirm } = options;
  const version = runtimeVersionSchema.parse(options.version);
  const artifact = await describeExecutable(executable);
  return withRuntimeStore(home, async (root, versions, scratch) => {
    const current = join(root, "current");
    const previous = await pointer(current);
    const installed = await installedVersion(home, current);
    if (installed && compareRuntimeVersions(installed, version) >= 0)
      return { version: installed, changed: false, active: false };
    await stageArtifact(versions, scratch, { version }, artifact, {
      verifyPlatform,
      bundledExecutable: executable,
    });
    const rehearsal = await rehearse?.(join(versions, version, "sigo"));
    // Without a usable selection no daemon can be running this store's release, so skip confirmation.
    const target = join("versions", version);
    const active = await activate(
      root,
      scratch,
      target,
      previous,
      installed ? { confirm, restartAndConfirm } : {},
    );
    return {
      version,
      changed: true,
      active,
      ...(rehearsal !== undefined && { migrationDurationMs: rehearsal.durationMs }),
    };
  });
}
