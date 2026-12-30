// Content-addressed L3 cache for Sigo Rust release binaries backed by `/v1/rust-bin/<target>/<sha256>`.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import { chmod, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const DEFAULT_WORKSPACE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const DEFAULT_CACHE_URL = "https://turbo-cache.sigo.sh";
const DEFAULT_TIMEOUT_MS = 120_000;
const HASH_CHUNK_BYTES = 64 * 1024;
const RUST_TARGET_RE = /^[a-z0-9_-]{1,64}$/;

const ROOT_MANIFEST_FILES = [
  ".cargo/config.toml",
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "herdr.lock.toml",
  "contexts/model-access/src/listed-models.json",
];
const SOURCE_DIRECTORIES = ["crates", "proto"];
const EXCLUDED_DIRECTORIES = new Set(["target", ".git"]);

function compareCodePoints(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assertValidTarget(target) {
  if (typeof target !== "string" || !RUST_TARGET_RE.test(target)) {
    throw new Error(`Invalid Rust target triple: ${String(target)}`);
  }
}

function readRustcVersionVerbose(cwd) {
  return execFileSync("rustc", ["--version", "--verbose"], {
    cwd,
    encoding: "utf8",
  }).trim();
}

function collectFilesRecursive(rootDir, relDir, results) {
  const fullDir = join(rootDir, relDir);
  if (!existsSync(fullDir)) return;
  const entries = readdirSync(fullDir, { withFileTypes: true }).sort((a, b) =>
    compareCodePoints(a.name, b.name),
  );
  for (const entry of entries) {
    const relPath = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
      collectFilesRecursive(rootDir, relPath, results);
    } else if (entry.isFile()) {
      results.push(relPath);
    }
  }
}

function streamFileIntoHash(hash, fullPath, relPath, buffer) {
  const fileStat = statSync(fullPath);
  hash.update(`file\0${relPath}\0${fileStat.size}\0`);
  const fd = openSync(fullPath, "r");
  try {
    let bytesRead = 0;
    do {
      bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead > 0) {
        hash.update(buffer.subarray(0, bytesRead));
      }
    } while (bytesRead > 0);
  } finally {
    closeSync(fd);
  }
  hash.update("\0");
}

/**
 * Compute a deterministic SHA-256 fingerprint for the Rust release binary of `target`.
 */
export function computeRustBinaryFingerprint({
  workspaceRoot = DEFAULT_WORKSPACE_ROOT,
  target,
  rustcVersion,
}) {
  assertValidTarget(target);
  const resolvedRoot = resolve(workspaceRoot);
  const resolvedRustc = (rustcVersion ?? readRustcVersionVerbose(resolvedRoot)).trim();
  if (resolvedRustc.length === 0) {
    throw new Error("rustcVersion must be a non-empty string");
  }

  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);

  hash.update("sigo-rust-bin-cache-v1\0");
  hash.update(`target\0${target}\0`);
  hash.update(`rustc\0${resolvedRustc}\0`);

  for (const relPath of ROOT_MANIFEST_FILES) {
    const fullPath = join(resolvedRoot, relPath);
    if (existsSync(fullPath) && statSync(fullPath).isFile()) {
      streamFileIntoHash(hash, fullPath, relPath, buffer);
    } else {
      hash.update(`missing\0${relPath}\0`);
    }
  }

  const sourceFiles = [];
  for (const dir of SOURCE_DIRECTORIES) {
    collectFilesRecursive(resolvedRoot, dir, sourceFiles);
  }
  sourceFiles.sort(compareCodePoints);

  for (const relPath of sourceFiles) {
    streamFileIntoHash(hash, join(resolvedRoot, relPath), relPath, buffer);
  }

  return hash.digest("hex");
}

function writeGithubOutput(outputPath, entries) {
  if (!outputPath) return;
  const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}\n`);
  appendFileSync(outputPath, lines.join(""));
}

function normalizeCacheUrl(cacheUrl) {
  return (cacheUrl?.trim() || DEFAULT_CACHE_URL).replace(/\/+$/, "");
}

function formatMib(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function buildEntryUrl(cacheUrl, target, fingerprint) {
  return `${normalizeCacheUrl(cacheUrl)}/v1/rust-bin/${target}/${fingerprint}`;
}

export async function restoreRustBinary({
  workspaceRoot = DEFAULT_WORKSPACE_ROOT,
  target,
  outPath,
  cacheUrl = process.env.SIGO_RUST_BIN_CACHE_URL,
  token = process.env.SIGO_RUST_BIN_CACHE_TOKEN,
  githubOutput = process.env.GITHUB_OUTPUT,
  rustcVersion,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const fingerprint = computeRustBinaryFingerprint({ workspaceRoot, target, rustcVersion });
  const trimmedToken = token?.trim() ?? "";
  if (!trimmedToken) {
    log(
      `rust-bin-cache: SIGO_RUST_BIN_CACHE_TOKEN is not set; skipping restore (target=${target}, fingerprint=${fingerprint})`,
    );
    writeGithubOutput(githubOutput, { hit: "false", fingerprint });
    return { hit: false, fingerprint, reason: "no-token" };
  }

  const resolvedOut = resolve(outPath);
  const url = buildEntryUrl(cacheUrl, target, fingerprint);
  let response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${trimmedToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`rust-bin-cache: restore failed with network error (${message}); continuing with build`);
    writeGithubOutput(githubOutput, { hit: "false", fingerprint });
    return { hit: false, fingerprint, reason: "network-error" };
  }

  if (response.status === 404) {
    await response.body?.cancel();
    log(`rust-bin-cache: cache miss (404) for ${target}/${fingerprint}`);
    writeGithubOutput(githubOutput, { hit: "false", fingerprint });
    return { hit: false, fingerprint, status: 404, reason: "miss" };
  }

  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel();
    log(
      `rust-bin-cache: restore skipped due to HTTP ${response.status} for ${target}/${fingerprint}`,
    );
    writeGithubOutput(githubOutput, { hit: "false", fingerprint });
    return { hit: false, fingerprint, status: response.status, reason: "http-error" };
  }

  const expectedLengthHeader = response.headers.get("content-length");
  const expectedLength =
    expectedLengthHeader !== null && /^\d+$/.test(expectedLengthHeader)
      ? Number(expectedLengthHeader)
      : null;

  await mkdir(dirname(resolvedOut), { recursive: true });
  const tmpPath = `${resolvedOut}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmpPath));
    const downloadedStat = await stat(tmpPath);
    if (downloadedStat.size === 0) {
      throw new Error("downloaded binary is empty");
    }
    if (expectedLength !== null && downloadedStat.size !== expectedLength) {
      throw new Error(
        `downloaded size mismatch (got ${downloadedStat.size}, expected ${expectedLength})`,
      );
    }
    await chmod(tmpPath, 0o755);
    await rename(tmpPath, resolvedOut);
    log(
      `rust-bin-cache: restored ${target}/${fingerprint} (${formatMib(downloadedStat.size)}) to ${resolvedOut}`,
    );
    writeGithubOutput(githubOutput, { hit: "true", fingerprint });
    return { hit: true, fingerprint, sizeBytes: downloadedStat.size };
  } catch (error) {
    try {
      await rm(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup of the partial temp file after a failed download.
    }
    const message = error instanceof Error ? error.message : String(error);
    log(`rust-bin-cache: restore failed while writing binary (${message}); continuing with build`);
    writeGithubOutput(githubOutput, { hit: "false", fingerprint });
    return { hit: false, fingerprint, reason: "write-error" };
  }
}

export async function saveRustBinary({
  workspaceRoot = DEFAULT_WORKSPACE_ROOT,
  target,
  binaryPath,
  cacheUrl = process.env.SIGO_RUST_BIN_CACHE_URL,
  token = process.env.SIGO_RUST_BIN_CACHE_TOKEN,
  rustcVersion,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const fingerprint = computeRustBinaryFingerprint({ workspaceRoot, target, rustcVersion });
  const trimmedToken = token?.trim() ?? "";
  if (!trimmedToken) {
    log(
      `rust-bin-cache: SIGO_RUST_BIN_CACHE_TOKEN is not set; skipping save (target=${target}, fingerprint=${fingerprint})`,
    );
    return { saved: false, fingerprint, reason: "no-token" };
  }

  const resolvedBinary = resolve(binaryPath);
  let binaryStat;
  try {
    binaryStat = await stat(resolvedBinary);
  } catch {
    log(`rust-bin-cache: warning: binary not found at ${resolvedBinary}; skipping save`);
    return { saved: false, fingerprint, reason: "missing-binary" };
  }
  if (!binaryStat.isFile() || binaryStat.size === 0) {
    log(`rust-bin-cache: warning: binary at ${resolvedBinary} is empty; skipping save`);
    return { saved: false, fingerprint, reason: "empty-binary" };
  }

  const url = buildEntryUrl(cacheUrl, target, fingerprint);
  try {
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${trimmedToken}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(binaryStat.size),
      },
      body: Readable.toWeb(createReadStream(resolvedBinary)),
      duplex: "half",
      signal: AbortSignal.timeout(timeoutMs),
    });

    await response.body?.cancel();
    if (response.ok) {
      log(
        `rust-bin-cache: saved ${target}/${fingerprint} (${formatMib(binaryStat.size)}) from ${resolvedBinary}`,
      );
      return { saved: true, fingerprint, status: response.status, sizeBytes: binaryStat.size };
    }
    if (response.status === 403) {
      log(
        `rust-bin-cache: warning: save rejected (403 read-only token) for ${target}/${fingerprint}`,
      );
      return { saved: false, fingerprint, status: 403, reason: "read-only" };
    }
    log(
      `rust-bin-cache: warning: save failed with HTTP ${response.status} for ${target}/${fingerprint}`,
    );
    return { saved: false, fingerprint, status: response.status, reason: "http-error" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`rust-bin-cache: warning: save failed with network error (${message})`);
    return { saved: false, fingerprint, reason: "network-error" };
  }
}

export function parseRustBinCacheArgs(args) {
  const [command, ...rest] = args;
  if (command !== "fingerprint" && command !== "restore" && command !== "save") {
    throw new Error(
      `Expected subcommand fingerprint|restore|save, received: ${String(command ?? "")}`,
    );
  }

  let target;
  let outPath;
  let binaryPath;
  let workspaceRoot = DEFAULT_WORKSPACE_ROOT;

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--target") {
      target = rest[++i];
    } else if (arg === "--out") {
      outPath = rest[++i];
    } else if (arg === "--binary") {
      binaryPath = rest[++i];
    } else if (arg === "--workspace") {
      workspaceRoot = resolve(rest[++i]);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  assertValidTarget(target);
  if (command === "restore" && !outPath) {
    throw new Error("restore requires --out <path>");
  }
  if (command === "save" && !binaryPath) {
    throw new Error("save requires --binary <path>");
  }

  return { command, target, outPath, binaryPath, workspaceRoot };
}

async function main() {
  const parsed = parseRustBinCacheArgs(process.argv.slice(2));
  if (parsed.command === "fingerprint") {
    const fingerprint = computeRustBinaryFingerprint({
      workspaceRoot: parsed.workspaceRoot,
      target: parsed.target,
    });
    process.stdout.write(`${fingerprint}\n`);
    return;
  }
  if (parsed.command === "restore") {
    await restoreRustBinary({
      workspaceRoot: parsed.workspaceRoot,
      target: parsed.target,
      outPath: parsed.outPath,
    });
    return;
  }
  await saveRustBinary({
    workspaceRoot: parsed.workspaceRoot,
    target: parsed.target,
    binaryPath: parsed.binaryPath,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
