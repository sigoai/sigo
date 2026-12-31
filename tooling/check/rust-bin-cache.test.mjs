import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, onTestFinished, test } from "vitest";

import {
  computeRustBinaryFingerprint,
  parseRustBinCacheArgs,
  restoreRustBinary,
  saveRustBinary,
} from "./rust-bin-cache.mjs";
import { RUST_VERSION } from "./rust-toolchain.mjs";

const RUSTC_VERSION = `rustc ${RUST_VERSION} (abc123456 2026-01-01)\nhost: x86_64-unknown-linux-gnu`;
const TARGET = "x86_64-unknown-linux-musl";
const SCRIPT_PATH = fileURLToPath(new URL("./rust-bin-cache.mjs", import.meta.url));
const execFileAsync = promisify(execFile);

function createWorkspaceFixture(extraFiles = {}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-rust-bin-cache-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    ".cargo/config.toml": '[env]\nLIBSQLITE3_FLAGS = ""\n',
    "Cargo.toml": '[workspace]\nmembers = ["crates/sigo"]\n',
    "Cargo.lock": 'version = 4\n[[package]]\nname = "sigo"\n',
    "rust-toolchain.toml": `[toolchain]\nchannel = "${RUST_VERSION}"\n`,
    "herdr.lock.toml": 'version = "0.1.23"\n',
    "crates/sigo/src/main.rs": 'fn main() { println!("hello"); }\n',
    "proto/sigo/v1/daemon.proto": 'syntax = "proto3";\n',
    ...extraFiles,
  };
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return root;
}

async function startMockCacheServer({
  writeToken = "write-secret",
  readToken = "read-secret",
  initialEntries = {},
} = {}) {
  const store = new Map(Object.entries(initialEntries));
  const requests = [];

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const auth = req.headers.authorization;
      const contentLength = req.headers["content-length"];
      requests.push({
        method: req.method,
        url: req.url,
        authorization: auth,
        contentLength,
        bodyLength: body.byteLength,
      });

      const isWrite = auth === `Bearer ${writeToken}`;
      const isRead = auth === `Bearer ${readToken}`;
      if (!isWrite && !isRead) {
        res.writeHead(401, { "Content-Type": "text/plain" });
        res.end("unauthorized");
        return;
      }

      const key = req.url ?? "";
      if (req.method === "GET") {
        const entry = store.get(key);
        if (entry === undefined) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("binary not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(entry.byteLength),
        });
        res.end(entry);
        return;
      }

      if (req.method === "PUT") {
        if (!isWrite) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("read-only token");
          return;
        }
        if (!contentLength) {
          res.writeHead(411, { "Content-Type": "text/plain" });
          res.end("content-length required");
          return;
        }
        store.set(key, body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ key }));
        return;
      }

      res.writeHead(405, { "Content-Type": "text/plain" });
      res.end("method not allowed");
    });
  });

  await new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", resolveListen);
  });
  onTestFinished(
    () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      }),
  );

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    store,
    requests,
  };
}

describe("computeRustBinaryFingerprint", () => {
  test("is deterministic for identical workspace inputs", () => {
    const rootA = createWorkspaceFixture();
    const rootB = createWorkspaceFixture();
    const fpA = computeRustBinaryFingerprint({
      workspaceRoot: rootA,
      target: TARGET,
      rustcVersion: RUSTC_VERSION,
    });
    const fpB = computeRustBinaryFingerprint({
      workspaceRoot: rootB,
      target: TARGET,
      rustcVersion: RUSTC_VERSION,
    });
    expect(fpA).toMatch(/^[0-9a-f]{64}$/);
    expect(fpA).toBe(fpB);
  });

  test("changes when target, rustc version, manifests, crates, or proto change", () => {
    const root = createWorkspaceFixture();
    const baseline = computeRustBinaryFingerprint({
      workspaceRoot: root,
      target: TARGET,
      rustcVersion: RUSTC_VERSION,
    });

    expect(
      computeRustBinaryFingerprint({
        workspaceRoot: root,
        target: "aarch64-apple-darwin",
        rustcVersion: RUSTC_VERSION,
      }),
    ).not.toBe(baseline);

    expect(
      computeRustBinaryFingerprint({
        workspaceRoot: root,
        target: TARGET,
        rustcVersion: "rustc 1.99.2",
      }),
    ).not.toBe(baseline);

    for (const relPath of [
      ".cargo/config.toml",
      "Cargo.toml",
      "Cargo.lock",
      "rust-toolchain.toml",
      "herdr.lock.toml",
      "contexts/model-access/src/listed-models.json",
      "crates/sigo/src/main.rs",
      "proto/sigo/v1/daemon.proto",
    ]) {
      const mutated = createWorkspaceFixture({ [relPath]: "mutated content\n" });
      const mutatedDigest = computeRustBinaryFingerprint({
        workspaceRoot: mutated,
        target: TARGET,
        rustcVersion: RUSTC_VERSION,
      });
      expect(mutatedDigest).not.toBe(baseline);
    }
  });

  test("ignores crates target/ build directories and unrelated repository files", () => {
    const cleanRoot = createWorkspaceFixture();
    const noisyRoot = createWorkspaceFixture({
      "crates/target/debug/junk.o": "ignored build output",
      "crates/sigo/target/release/sigo": "ignored nested target",
      "README.md": "unrelated documentation change",
      "apps/web/src/app.tsx": "unrelated web source",
    });
    expect(
      computeRustBinaryFingerprint({
        workspaceRoot: noisyRoot,
        target: TARGET,
        rustcVersion: RUSTC_VERSION,
      }),
    ).toBe(
      computeRustBinaryFingerprint({
        workspaceRoot: cleanRoot,
        target: TARGET,
        rustcVersion: RUSTC_VERSION,
      }),
    );
  });
});

describe("restoreRustBinary", () => {
  test("downloads binary on hit, makes it executable, and writes GITHUB_OUTPUT", async () => {
    const root = createWorkspaceFixture();
    const fingerprint = computeRustBinaryFingerprint({
      workspaceRoot: root,
      target: TARGET,
      rustcVersion: RUSTC_VERSION,
    });
    const binaryBytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0xaa, 0xbb]);
    const server = await startMockCacheServer({
      initialEntries: { [`/v1/rust-bin/${TARGET}/${fingerprint}`]: binaryBytes },
    });

    const outPath = join(root, "out", "sigo");
    const githubOutput = join(root, "github-output.txt");
    const logs = [];
    const result = await restoreRustBinary({
      workspaceRoot: root,
      target: TARGET,
      outPath,
      cacheUrl: server.baseUrl,
      token: "read-secret",
      githubOutput,
      rustcVersion: RUSTC_VERSION,
      log: (line) => logs.push(line),
    });

    expect(result).toEqual({ hit: true, fingerprint, sizeBytes: binaryBytes.byteLength });
    expect(readFileSync(outPath)).toEqual(binaryBytes);
    expect(statSync(outPath).mode & 0o777).toBe(0o755);
    expect(readdirSync(dirname(outPath))).toEqual(["sigo"]);
    expect(readFileSync(githubOutput, "utf8")).toBe(`hit=true\nfingerprint=${fingerprint}\n`);
    expect(logs.join("\n")).not.toContain("read-secret");
  });

  test("fails open on 404 cache miss and writes hit=false", async () => {
    const root = createWorkspaceFixture();
    const server = await startMockCacheServer();
    const outPath = join(root, "out", "sigo");
    const githubOutput = join(root, "github-output.txt");
    const logs = [];

    const result = await restoreRustBinary({
      workspaceRoot: root,
      target: TARGET,
      outPath,
      cacheUrl: server.baseUrl,
      token: "read-secret",
      githubOutput,
      rustcVersion: RUSTC_VERSION,
      log: (line) => logs.push(line),
    });

    expect(result).toMatchObject({ hit: false, status: 404, reason: "miss" });
    expect(existsSync(outPath)).toBe(false);
    expect(readFileSync(githubOutput, "utf8")).toBe(
      `hit=false\nfingerprint=${result.fingerprint}\n`,
    );
  });

  test("fails open on 401 unauthorized without leaking token", async () => {
    const root = createWorkspaceFixture();
    const server = await startMockCacheServer();
    const outPath = join(root, "out", "sigo");
    const githubOutput = join(root, "github-output.txt");
    const logs = [];

    const result = await restoreRustBinary({
      workspaceRoot: root,
      target: TARGET,
      outPath,
      cacheUrl: server.baseUrl,
      token: "bad-secret-value",
      githubOutput,
      rustcVersion: RUSTC_VERSION,
      log: (line) => logs.push(line),
    });

    expect(result).toMatchObject({ hit: false, status: 401, reason: "http-error" });
    expect(existsSync(outPath)).toBe(false);
    expect(readFileSync(githubOutput, "utf8")).toBe(
      `hit=false\nfingerprint=${result.fingerprint}\n`,
    );
    expect(logs.join("\n")).not.toContain("bad-secret-value");
  });

  test("fails open when token is unset without issuing HTTP requests", async () => {
    const root = createWorkspaceFixture();
    const server = await startMockCacheServer();
    const githubOutput = join(root, "github-output.txt");

    const result = await restoreRustBinary({
      workspaceRoot: root,
      target: TARGET,
      outPath: join(root, "out", "sigo"),
      cacheUrl: server.baseUrl,
      token: "",
      githubOutput,
      rustcVersion: RUSTC_VERSION,
      log: () => {},
    });

    expect(result).toMatchObject({ hit: false, reason: "no-token" });
    expect(server.requests).toHaveLength(0);
    expect(readFileSync(githubOutput, "utf8")).toBe(
      `hit=false\nfingerprint=${result.fingerprint}\n`,
    );
  });

  test("rejects empty response payloads and cleans up temp files", async () => {
    const root = createWorkspaceFixture();
    const fingerprint = computeRustBinaryFingerprint({
      workspaceRoot: root,
      target: TARGET,
      rustcVersion: RUSTC_VERSION,
    });
    const server = await startMockCacheServer({
      initialEntries: { [`/v1/rust-bin/${TARGET}/${fingerprint}`]: Buffer.alloc(0) },
    });
    const outPath = join(root, "out", "sigo");

    const result = await restoreRustBinary({
      workspaceRoot: root,
      target: TARGET,
      outPath,
      cacheUrl: server.baseUrl,
      token: "read-secret",
      rustcVersion: RUSTC_VERSION,
      log: () => {},
    });

    expect(result).toMatchObject({ hit: false, reason: "write-error" });
    expect(existsSync(outPath)).toBe(false);
    expect(readdirSync(dirname(outPath))).toEqual([]);
  });

  test("fails open on network errors", async () => {
    const root = createWorkspaceFixture();
    const githubOutput = join(root, "github-output.txt");
    const server = createServer();
    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Expected TCP address");
    const closedUrl = `http://127.0.0.1:${address.port}`;
    await new Promise((resolveClose) => server.close(() => resolveClose()));

    const result = await restoreRustBinary({
      workspaceRoot: root,
      target: TARGET,
      outPath: join(root, "out", "sigo"),
      cacheUrl: closedUrl,
      token: "read-secret",
      githubOutput,
      rustcVersion: RUSTC_VERSION,
      log: () => {},
    });

    expect(result).toMatchObject({ hit: false, reason: "network-error" });
    expect(readFileSync(githubOutput, "utf8")).toBe(
      `hit=false\nfingerprint=${result.fingerprint}\n`,
    );
  });
});

describe("saveRustBinary", () => {
  test("uploads binary with Content-Length on 200", async () => {
    const root = createWorkspaceFixture();
    const server = await startMockCacheServer();
    const binaryPath = join(root, "sigo");
    const payload = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x01, 0x02, 0x03, 0x04]);
    writeFileSync(binaryPath, payload);

    const logs = [];
    const result = await saveRustBinary({
      workspaceRoot: root,
      target: TARGET,
      binaryPath,
      cacheUrl: server.baseUrl,
      token: "write-secret",
      rustcVersion: RUSTC_VERSION,
      log: (line) => logs.push(line),
    });

    expect(result).toMatchObject({ saved: true, status: 200, sizeBytes: payload.byteLength });
    const key = `/v1/rust-bin/${TARGET}/${result.fingerprint}`;
    expect(server.store.get(key)).toEqual(payload);
    expect(server.requests[0]).toMatchObject({
      method: "PUT",
      url: key,
      contentLength: String(payload.byteLength),
    });
    expect(logs.join("\n")).not.toContain("write-secret");
  });

  test("warns and fails open on 403 read-only token", async () => {
    const root = createWorkspaceFixture();
    const server = await startMockCacheServer();
    const binaryPath = join(root, "sigo");
    writeFileSync(binaryPath, Buffer.from("binary-bytes"));

    const logs = [];
    const result = await saveRustBinary({
      workspaceRoot: root,
      target: TARGET,
      binaryPath,
      cacheUrl: server.baseUrl,
      token: "read-secret",
      rustcVersion: RUSTC_VERSION,
      log: (line) => logs.push(line),
    });

    expect(result).toMatchObject({ saved: false, status: 403, reason: "read-only" });
    expect(server.store.size).toBe(0);
    expect(logs.join("\n")).toContain("403");
    expect(logs.join("\n")).not.toContain("read-secret");
  });
});

describe("CLI interface", () => {
  test("parses subcommands and validates required flags", () => {
    expect(parseRustBinCacheArgs(["fingerprint", "--target", TARGET])).toMatchObject({
      command: "fingerprint",
      target: TARGET,
    });
    expect(() => parseRustBinCacheArgs(["restore", "--target", TARGET])).toThrow(/--out/);
    expect(() => parseRustBinCacheArgs(["save", "--target", TARGET])).toThrow(/--binary/);
    expect(() => parseRustBinCacheArgs(["fingerprint", "--target", "../bad"])).toThrow(/Invalid/);
  });

  test("executes fingerprint, save, and restore subcommands end to end", async () => {
    const root = createWorkspaceFixture();
    const server = await startMockCacheServer();
    const builtBinary = join(root, "built-sigo");
    const restoredBinary = join(root, "restored-sigo");
    const githubOutput = join(root, "github-output.txt");
    const payload = Buffer.from("compiled-rust-binary");
    writeFileSync(builtBinary, payload);

    const { stdout: fpOut } = await execFileAsync(
      process.execPath,
      [SCRIPT_PATH, "fingerprint", "--target", TARGET, "--workspace", root],
      { encoding: "utf8" },
    );
    const fingerprint = fpOut.trim();
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);

    await execFileAsync(
      process.execPath,
      [SCRIPT_PATH, "save", "--target", TARGET, "--binary", builtBinary, "--workspace", root],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SIGO_RUST_BIN_CACHE_URL: server.baseUrl,
          SIGO_RUST_BIN_CACHE_TOKEN: "write-secret",
        },
      },
    );

    await execFileAsync(
      process.execPath,
      [SCRIPT_PATH, "restore", "--target", TARGET, "--out", restoredBinary, "--workspace", root],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SIGO_RUST_BIN_CACHE_URL: server.baseUrl,
          SIGO_RUST_BIN_CACHE_TOKEN: "read-secret",
          GITHUB_OUTPUT: githubOutput,
        },
      },
    );

    expect(readFileSync(restoredBinary)).toEqual(payload);
    expect(readFileSync(githubOutput, "utf8")).toBe(`hit=true\nfingerprint=${fingerprint}\n`);
  }, 20_000);
});
