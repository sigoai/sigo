import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  TERMINAL_RECORDS_VERSION,
  terminalDirectorySchema,
} from "../../contexts/terminals/src/contract.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { compiledSigo, readInstanceHolder, runHostDaemon } from "./host-daemon-fixture.ts";

function runSigoAsync(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  executable: string,
  timeoutMs = 25_000,
): Promise<{ code: number | null; stdout: string; stderr: string; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, output: `${stdout}${stderr}` });
    });
  });
}
import { detectBinaryRuntime } from "./host-daemon-memory-benchmark-helpers.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { openRecordsChannel } from "./records-channel.ts";
import { withComputers } from "./remote-computer-fixture.ts";
import { rustRuntimeStoreDir } from "./worker-upgrade-fixture.ts";

async function requireRustBinary(): Promise<string> {
  const executable = compiledSigo();
  const runtime = await detectBinaryRuntime(executable);
  test.skip(
    runtime !== "rust",
    "Requires Rust sigo executable (SIGO_TEST_CLI=target/release/sigo).",
  );
  return executable;
}

function ustarHeader(
  name: string,
  size: number,
  mode: number,
  typeFlag: string,
  linkName = "",
): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(name.length, 100), "utf8");
  header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, 1, "ascii");
  if (linkName) {
    header.write(linkName, 157, Math.min(linkName.length, 100), "utf8");
  }
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function packTarGz(
  entries: readonly {
    name: string;
    content?: Buffer;
    mode: number;
    typeFlag: string;
    linkName?: string;
  }[],
): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const content = entry.content ?? Buffer.alloc(0);
    blocks.push(
      ustarHeader(entry.name, content.length, entry.mode, entry.typeFlag, entry.linkName),
    );
    if (content.length > 0) {
      blocks.push(content);
      const rem = content.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function makeWrapperBytes(realBinary: string, version: string): Buffer {
  return Buffer.from(
    `#!/bin/sh\nexport SIGO_RUNTIME_RELEASE_VERSION="${version}"\nexec "${realBinary}" "$@"\n`,
    "utf8",
  );
}

function buildReleaseArchive(executableBytes: Buffer, version: string): Buffer {
  return packTarGz([
    { name: "sigo", content: executableBytes, mode: 0o755, typeFlag: "0" },
    { name: "web/", mode: 0o755, typeFlag: "5" },
    {
      name: "web/index.html",
      content: Buffer.from(`<!doctype html><html><body>Sigo ${version}</body></html>`, "utf8"),
      mode: 0o644,
      typeFlag: "0",
    },
  ]);
}

interface SignedFeed {
  origin: string;
  publicKey: string;
  setRelease(
    version: string,
    archive: Buffer,
    options?: { expired?: boolean; badSignature?: boolean },
  ): void;
  close(): Promise<void>;
}

async function startSignedFeed(): Promise<SignedFeed> {
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ format: "jwk" }).x;
  if (!publicKey) throw new Error("Failed to export Ed25519 public key.");

  const platform = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const routes = new Map<string, Buffer>();

  const server = createServer((req, res) => {
    const body = req.url ? routes.get(req.url) : undefined;
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Length": body.length }).end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind signed feed.");

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    publicKey,
    setRelease(version, archive, options = {}) {
      const nowMs = Date.now();
      const publishedAt = new Date(nowMs - (options.expired ? 7_200_000 : 60_000))
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      const expiresAt = new Date(nowMs + (options.expired ? -60_000 : 3_600_000))
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      const filename = `sigo-${version}-${platform}-${arch}.tar.gz`;
      const payload = Buffer.from(
        JSON.stringify({
          schemaVersion: 2,
          version,
          publishedAt,
          expiresAt,
          artifacts: [
            {
              platform,
              arch,
              filename,
              format: "tar.gz",
              bytes: archive.length,
              sha256: createHash("sha256").update(archive).digest("hex"),
            },
          ],
        }),
        "utf8",
      );
      const signature = sign(null, payload, keys.privateKey);
      if (options.badSignature) signature.fill(0);
      routes.set(
        "/cli/latest.json",
        Buffer.from(
          JSON.stringify({
            payload: payload.toString("base64url"),
            signature: signature.toString("base64url"),
          }),
          "utf8",
        ),
      );
      routes.set(`/cli/releases/${version}/${filename}`, archive);
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function stopLiveDaemon(stateDir: string): void {
  const lockPath = join(stateDir, "instance.lock");
  if (!existsSync(lockPath)) return;
  try {
    using db = new DatabaseSync(lockPath);
    const row = db.prepare("SELECT pid FROM holder WHERE singleton = 1").get() as
      | { pid?: number }
      | undefined;
    if (typeof row?.pid === "number" && row.pid > 0) {
      try {
        process.kill(row.pid, "SIGTERM");
      } catch {
        // Already exited.
      }
    }
  } catch {
    // Ignore locked/cleaned-up db during teardown.
  }
}

test("Rust signed update enforces signature/expiry/downgrade/symlink rejection and aborts on rehearsal failure", async () => {
  const rustBin = await requireRustBinary();
  const root = mkdtempSync("/tmp/sigo-rust-upd-sec-");
  const home = join(root, "home");
  const stateDir = join(root, "state");
  const binDir = join(root, "bin");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const feed = await startSignedFeed();

  try {
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      SIGO_STATE_DIR: stateDir,
      SIGO_RUNTIME_RELEASE_VERSION: "1.0.0",
      SIGO_RUNTIME_PUBLIC_KEY: feed.publicKey,
      SIGO_RUNTIME_UPDATE_ORIGIN: feed.origin,
    };

    // 1. Seed runtime store at 1.0.0 and install command shim.
    const boot = await runSigoAsync(
      baseEnv,
      ["update", "--bootstrap", "--install-command", "--bin-dir", binDir, "--json"],
      rustBin,
    );
    expect(boot.code, boot.output).toBe(0);
    expect(JSON.parse(boot.stdout)).toMatchObject({
      type: "runtime_update",
      version: "1.0.0",
      changed: true,
      commandPath: join(binDir, "sigo"),
    });

    const store = rustRuntimeStoreDir(home, baseEnv);
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.0.0");

    // 2. Reject bad signature, expired manifest, and symlink inside archive.
    const valid120 = buildReleaseArchive(makeWrapperBytes(rustBin, "1.2.0"), "1.2.0");
    feed.setRelease("1.2.0", valid120, { badSignature: true });
    expect((await runSigoAsync(baseEnv, ["update", "--json"], rustBin)).code).toBe(1);

    feed.setRelease("1.2.0", valid120, { expired: true });
    expect((await runSigoAsync(baseEnv, ["update", "--json"], rustBin)).code).toBe(1);

    const symlinkAttack = packTarGz([
      { name: "web/evil", mode: 0o777, typeFlag: "2", linkName: "/etc/passwd" },
    ]);
    feed.setRelease("1.2.1", symlinkAttack);
    const symOut = await runSigoAsync(baseEnv, ["update", "--json"], rustBin);
    expect(symOut.code).toBe(1);
    expect(symOut.output).toContain("unsafe archive entry");
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.0.0");

    // 3. Migration rehearsal failure aborts without mutating live WAL SQLite store.
    using liveDb = new DatabaseSync(join(stateDir, "bots.sqlite"));
    liveDb.exec(
      "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('keep-wal');",
    );
    const failingMigrationCandidate = buildReleaseArchive(
      Buffer.from(
        '#!/bin/sh\nif [ "$1" = "--internal-rehearse-migrations" ]; then echo \'rehearsal boom\' >&2; exit 1; fi\nexit 0\n',
        "utf8",
      ),
      "1.2.2",
    );
    feed.setRelease("1.2.2", failingMigrationCandidate);
    const failReh = await runSigoAsync(baseEnv, ["update", "--json"], rustBin);
    expect(failReh.code).toBe(1);
    expect(failReh.output).toContain("rehearsal boom");
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.0.0");
    const row = liveDb.prepare("SELECT v FROM notes").get() as { v: string };
    expect(row.v).toBe("keep-wal");

    // 4. Valid signed 1.2.0 archive upgrades cleanly, and downgrade to 1.1.0 is rejected.
    feed.setRelease("1.2.0", valid120);
    const ok120 = await runSigoAsync(baseEnv, ["update", "--json"], rustBin);
    expect(ok120.code, ok120.output).toBe(0);
    expect(JSON.parse(ok120.stdout)).toMatchObject({
      type: "runtime_update",
      version: "1.2.0",
      changed: true,
    });
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.2.0");

    const valid110 = buildReleaseArchive(makeWrapperBytes(rustBin, "1.1.0"), "1.1.0");
    feed.setRelease("1.1.0", valid110);
    const downgrade = await runSigoAsync(baseEnv, ["update", "--json"], rustBin);
    expect(downgrade.code).toBe(1);
    expect(downgrade.output).toContain("downgrade");
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.2.0");
  } finally {
    await feed.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Rust live signed upgrade resumes terminal with zero gaps and rolls back broken candidates (SIGO-692/686)", async () => {
  const rustBin = await requireRustBinary();
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC for real herdr-core PTY continuity.");

  const root = mkdtempSync("/tmp/sigo-rust-live-upd-");
  const home = join(root, "home");
  const stateDir = join(root, "state");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });

  const core = await startCore(join(root, "core"), "rust-upgrade-probe");
  const feed = await startSignedFeed();
  const previousProtocol = process.env.SIGO_TEST_DAEMON_PROTOCOL;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;

  try {
    const store = rustRuntimeStoreDir(home);
    mkdirSync(join(store, "versions", "1.0.0"), { recursive: true, mode: 0o700 });
    const v100Exe = join(store, "versions", "1.0.0", "sigo");
    writeFileSync(v100Exe, makeWrapperBytes(rustBin, "1.0.0"), { mode: 0o700 });
    chmodSync(v100Exe, 0o700);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      SIGO_STATE_DIR: stateDir,
      SIGO_PORT: "0",
      HC_SOCKET: core.socketPath,
      SIGO_CORE_SOCKETS: "[]",
      SIGO_RUNTIME_RELEASE_VERSION: "1.0.0",
      SIGO_RUNTIME_PUBLIC_KEY: feed.publicKey,
      SIGO_RUNTIME_UPDATE_ORIGIN: feed.origin,
    };
    delete env.SIGO_RELAY_ORIGIN;

    // Seed `current -> versions/1.0.0` via bootstrap, then start live v1.0.0 Host daemon.
    const seeded = await runSigoAsync(env, ["update", "--bootstrap", "--json"], v100Exe);
    expect(seeded.code, seeded.output).toBe(0);
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.0.0");

    daemon = runHostDaemon(env, 15_000, false, v100Exe);
    const origin = await daemon.origin;
    const beforePid = (await readInstanceHolder(stateDir))?.pid;
    expect(beforePid).toBeTruthy();

    process.env.SIGO_TEST_DAEMON_PROTOCOL = "proto";
    const owner = await localOwnerFetch(stateDir, origin);
    const dirRes = await owner("/api/terminals");
    expect(dirRes.status).toBe(200);
    const directory = terminalDirectorySchema.parse(await dirRes.json());
    const coreId = directory.cores[0]?.coreId;
    expect(coreId).toBeTruthy();

    const reference = {
      environmentId: directory.environmentId,
      coreId: coreId!,
      address: "t7",
    };

    const beforeProbe = await core.probe();

    // 1. Broken candidate (passes rehearsal, crashes exit 23 on daemon run) MUST roll back automatically to v1.0.0!
    const broken101 = buildReleaseArchive(
      Buffer.from(
        '#!/bin/sh\nif [ "$1" = "--internal-rehearse-migrations" ]; then exit 0; fi\nexit 23\n',
        "utf8",
      ),
      "1.0.1",
    );
    feed.setRelease("1.0.1", broken101);
    const rollbackRes = await runSigoAsync(env, ["update", "--json"], rustBin);
    expect(rollbackRes.code).toBe(1);
    expect(rollbackRes.output).toContain("rolled back to Sigo 1.0.0");
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.0.0");

    const healthJson = JSON.parse(readFileSync(join(stateDir, "daemon-health.json"), "utf8")) as {
      outcome: string;
      version: string;
      code: string;
    };
    expect(healthJson).toMatchObject({
      outcome: "failed",
      version: "1.0.1",
      code: "upgrade_candidate_unhealthy",
    });

    const afterRollbackHolder = await readInstanceHolder(stateDir);
    expect(afterRollbackHolder?.pid).toBeTruthy();

    // 2. Mount live terminal on the rolled-back healthy v1.0.0 daemon, then perform a healthy signed upgrade to v1.1.0!
    const channel = await openRecordsChannel(origin, owner.cookie);
    channel.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });
    await expect
      .poll(() => channel.records.find((r) => r.kind === "hello"), { timeout: 10_000 })
      .toMatchObject({ kind: "hello", version: TERMINAL_RECORDS_VERSION });
    await expect
      .poll(() => channel.output(1).toString("utf8"), { timeout: 10_000 })
      .toContain("KEYS[]");
    const started = channel.records.find((r) => r.kind === "resume_started");
    if (!started || started.kind !== "resume_started") {
      throw new Error("Missing resume_started record.");
    }
    const cursor = { id: started.id, offset: channel.output(1).length };
    channel.close();

    // Inject terminal output right before upgrade, then execute signed upgrade to v1.1.0.
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "m",
      force: true,
      wait: false,
    });

    const valid110 = buildReleaseArchive(makeWrapperBytes(rustBin, "1.1.0"), "1.1.0");
    feed.setRelease("1.1.0", valid110);
    const upgraded = await runSigoAsync(env, ["update", "--json"], rustBin);
    expect(upgraded.code, upgraded.output).toBe(0);
    const parsedUpgrade = z
      .object({
        type: z.literal("runtime_update"),
        version: z.literal("1.1.0"),
        changed: z.literal(true),
        active: z.literal(true),
      })
      .parse(JSON.parse(upgraded.stdout));
    expect(parsedUpgrade.version).toBe("1.1.0");
    expect(readlinkSync(join(store, "current"))).toBe("versions/1.1.0");

    const afterUpgradeHolder = await readInstanceHolder(stateDir);
    expect(afterUpgradeHolder?.pid).toBeTruthy();
    expect(afterUpgradeHolder?.pid).not.toBe(afterRollbackHolder?.pid);

    // 3. Resume from saved cursor on v1.1.0 and verify lossless continuity + live input on original PTY!
    const owner2 = await localOwnerFetch(stateDir, origin);
    const resumed = await openRecordsChannel(origin, owner2.cookie);
    try {
      resumed.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
      await expect
        .poll(() => resumed.records.find((r) => r.kind === "resume_started"), { timeout: 10_000 })
        .toMatchObject({ kind: "resume_started", mountId: 1, snapshot: false });
      await expect
        .poll(() => resumed.output(1).toString("utf8"), { timeout: 10_000 })
        .toContain("KEYS[6d0d]");

      resumed.send({ kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
      const ctrl = await resumed.control(1, 1);
      expect(ctrl.take).toBe("taken");
      resumed.send({
        kind: "input",
        mountId: 1,
        epoch: ctrl.epoch,
        seq: 1,
        data: Buffer.from("ab", "ascii"),
      });
      await expect
        .poll(async () => (await core.probe()).keys, { timeout: 10_000 })
        .toBe("6d0d6162");
      const afterProbe = await core.probe();
      expect(afterProbe.pid).toBe(beforeProbe.pid);
    } finally {
      resumed.close();
    }
  } finally {
    if (previousProtocol === undefined) delete process.env.SIGO_TEST_DAEMON_PROTOCOL;
    else process.env.SIGO_TEST_DAEMON_PROTOCOL = previousProtocol;
    stopLiveDaemon(stateDir);
    await cleanUp(
      () => daemon?.stop(),
      () => feed.close(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Rust remote Computer update over Relay rolls back unhealthy candidates and preserves PTY across upgrade (SIGO-872)", async () => {
  const rustBin = await requireRustBinary();
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC for real Relay + herdr-core test.");
  test.setTimeout(120_000);

  const feed = await startSignedFeed();
  const wrapperDir = mkdtempSync("/tmp/sigo-remote-upd-bin-");
  const prevCli = process.env.SIGO_TEST_CLI;
  const prevCliUpdate = process.env.SIGO_TEST_CLI_UPDATE;

  const makeFeedWrapper = (version: string) =>
    Buffer.from(
      [
        "#!/bin/sh",
        `export SIGO_RUNTIME_RELEASE_VERSION="${version}"`,
        `export SIGO_RUNTIME_PUBLIC_KEY="${feed.publicKey}"`,
        `export SIGO_RUNTIME_UPDATE_ORIGIN="${feed.origin}"`,
        `exec "${rustBin}" "$@"`,
        "",
      ].join("\n"),
      "utf8",
    );

  const v100Path = join(wrapperDir, "sigo-1.0.0");
  const v110Path = join(wrapperDir, "sigo-1.1.0");
  writeFileSync(v100Path, makeFeedWrapper("1.0.0"), { mode: 0o700 });
  writeFileSync(v110Path, makeFeedWrapper("1.1.0"), { mode: 0o700 });
  chmodSync(v100Path, 0o700);
  chmodSync(v110Path, 0o700);
  process.env.SIGO_TEST_CLI = v100Path;
  process.env.SIGO_TEST_CLI_UPDATE = v110Path;

  const devicesSchema = z.object({
    pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
  });

  try {
    await withComputers(async ({ from, to, id, run, runNew, clientEnv, destinationProbe }) => {
      // 1. Enroll and approve source Computer as a Trusted device on destination Computer.
      expect(runNew(from, "computer", "connect", id).code).toBe(6);
      const { pending } = devicesSchema.parse(JSON.parse(run(to, "device", "list").stdout));
      expect(pending).toHaveLength(1);
      expect(run(to, "device", "approve", pending[0]!.deviceId, "--yes").code).toBe(0);

      const beforeConnect = runNew(from, "computer", "connect", id);
      expect(beforeConnect.code, beforeConnect.output).toBe(0);
      expect(JSON.parse(beforeConnect.stdout)).toMatchObject({
        type: "computer_connect",
        version: "1.0.0",
        updateAvailable: true,
      });
      const beforeProbe = await destinationProbe();

      // 2. Unhealthy signed candidate (passes rehearsal, exits 23 on daemon run) MUST roll back automatically to 1.0.0!
      const broken101 = buildReleaseArchive(
        Buffer.from(
          '#!/bin/sh\nif [ "$1" = "--internal-rehearse-migrations" ]; then exit 0; fi\nexit 23\n',
          "utf8",
        ),
        "1.0.1",
      );
      feed.setRelease("1.0.1", broken101);
      const badReq = runNew(from, "computer", "update", id);
      expect(badReq.code, badReq.output).toBe(0);
      expect(JSON.parse(badReq.stdout)).toMatchObject({ type: "computer_update", id });

      const healthFile = join(String(to.SIGO_STATE_DIR), "daemon-health.json");
      await expect
        .poll(
          () => {
            if (!existsSync(healthFile)) return undefined;
            return JSON.parse(readFileSync(healthFile, "utf8")) as {
              outcome: string;
              version: string;
              code: string;
            };
          },
          { timeout: 30_000 },
        )
        .toMatchObject({
          outcome: "failed",
          version: "1.0.1",
          code: "upgrade_candidate_unhealthy",
        });

      // Target Computer MUST automatically roll back and remain reachable at 1.0.0.
      await expect
        .poll(
          () => {
            const res = runNew(from, "computer", "connect", id);
            return res.code === 0 ? JSON.parse(res.stdout) : undefined;
          },
          { timeout: 30_000 },
        )
        .toMatchObject({
          type: "computer_connect",
          version: "1.0.0",
          updateAvailable: true,
        });
      expect(existsSync(join(rustRuntimeStoreDir(String(to.HOME)), "current"))).toBe(false);

      // 3. Healthy signed 1.1.0 release upgrades target seamlessly via `sigo update --computer <id>` and preserves live PTY!
      feed.setRelease("1.1.0", buildReleaseArchive(makeFeedWrapper("1.1.0"), "1.1.0"));
      const goodReq = runNew(from, "update", "--computer", id);
      expect(goodReq.code, goodReq.output).toBe(0);
      expect(JSON.parse(goodReq.stdout)).toMatchObject({ type: "computer_update", id });

      await expect
        .poll(
          () => {
            const res = runNew(from, "computer", "connect", id);
            return res.code === 0 ? JSON.parse(res.stdout) : undefined;
          },
          { timeout: 30_000 },
        )
        .toMatchObject({
          type: "computer_connect",
          version: "1.1.0",
          updateAvailable: false,
        });
      expect(readlinkSync(join(rustRuntimeStoreDir(String(to.HOME)), "current"))).toBe(
        "versions/1.1.0",
      );

      // Verify original herdr-core PTY PID survived cutover and accepts remote terminal writes.
      // Use async spawn here because `feed` runs in this test process and `runNew` may auto-update `from`.
      const listed = await runSigoAsync(
        clientEnv(from),
        ["--json", "terminal", "list", "--computer", id],
        v110Path,
      );
      expect(listed.code, listed.output).toBe(0);
      const { terminals } = z
        .object({
          terminals: z.array(z.object({ selector: z.string(), name: z.string() })),
        })
        .parse(JSON.parse(listed.stdout));
      const destTerm = terminals.find(({ name }) => name === "destination-terminal");
      expect(destTerm).toBeDefined();

      const sent = await runSigoAsync(
        clientEnv(from),
        ["--json", "terminal", "send", destTerm!.selector, "ok"],
        v110Path,
      );
      expect(sent.code, sent.output).toBe(0);
      await expect
        .poll(async () => (await destinationProbe()).keys, { timeout: 10_000 })
        .toContain("6f6b");
      const afterProbe = await destinationProbe();
      expect(afterProbe.pid).toBe(beforeProbe.pid);
    });
  } finally {
    if (prevCli === undefined) delete process.env.SIGO_TEST_CLI;
    else process.env.SIGO_TEST_CLI = prevCli;
    if (prevCliUpdate === undefined) delete process.env.SIGO_TEST_CLI_UPDATE;
    else process.env.SIGO_TEST_CLI_UPDATE = prevCliUpdate;
    await feed.close();
    rmSync(wrapperDir, { recursive: true, force: true });
  }
});
