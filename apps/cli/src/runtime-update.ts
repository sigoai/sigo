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
import {
  compareRuntimeVersions,
  runtimeArtifactPath,
  runtimeVersionSchema,
  verifyRuntimeManifest,
  type RuntimeArtifact,
} from "./runtime-manifest.ts";
import { currentRuntime, runtimeStore } from "./runtime-store.ts";

export interface RuntimeUpdateOptions {
  readonly home: string;
  readonly origin: URL;
  readonly key: string;
  readonly verifyPlatform: (file: string) => Promise<void>;
  readonly confirm?: (version: string) => Promise<void>;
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
  try {
    await confirm(basename(target));
    await swapPointer(scratch, target, join(root, "current"));
  } finally {
    await unlink(pending);
  }
}

export async function installRuntimeRelease(
  options: RuntimeUpdateOptions,
): Promise<{ version: string; changed: boolean }> {
  const { home, key, origin, confirm } = options;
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
    if (changed && confirm) await confirmCandidate(root, scratch, target, confirm);
    else if (changed) await swapPointer(scratch, target, current);
    else await confirm?.(release.version);
    return { version: release.version, changed };
  });
}

/** Cold install the already authenticated executable delivered by an installer. */
export async function seedInstalledRuntime(
  home: string,
  executable: string,
  version: string,
  verifyPlatform: (file: string) => Promise<void>,
): Promise<{ version: string; changed: boolean }> {
  runtimeVersionSchema.parse(version);
  return withRuntimeStore(home, async (root, versions, scratch) => {
    const current = join(root, "current");
    if ((await pointer(current)) !== undefined) {
      const active = await currentRuntime(home);
      return { version: basename(dirname(active)), changed: false };
    }
    const info = await lstat(executable);
    if (!info.isFile() || (info.mode & 0o022) !== 0)
      throw new Error("The installer runtime must be a protected executable.");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(executable)) hash.update(chunk);
    const artifact = {
      bytes: info.size,
      sha256: hash.digest("hex"),
      platform: process.platform,
      arch: process.arch,
    };
    if (
      (artifact.platform !== "darwin" && artifact.platform !== "linux") ||
      (artifact.arch !== "arm64" && artifact.arch !== "x64")
    )
      throw new Error("This Sigo installer does not support this platform.");
    await stageArtifact(
      versions,
      scratch,
      { version },
      { ...artifact, platform: artifact.platform, arch: artifact.arch },
      {
        verifyPlatform,
        bundledExecutable: executable,
      },
    );
    await swapPointer(scratch, join("versions", version), current);
    return { version, changed: true };
  });
}
