// Rust Host daemon start-to-`hello` latency budget gate (ADR-0072: p95 <= 50 ms).
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runHostDaemon } from "../tests/host-daemon-fixture.ts";
import { connectProtoLocalDaemon } from "../tests/proto-backend/index.ts";

let executableArg;
let budgetP95Ms = 50;
let sampleCount = 30;
let warmupCount = 1;

const cliArgs = process.argv.slice(2);
for (let i = 0; i < cliArgs.length; i++) {
  const arg = cliArgs[i];
  if (arg === "--budget-p95") {
    budgetP95Ms = Number(cliArgs[++i]);
  } else if (arg === "--samples") {
    sampleCount = Number(cliArgs[++i]);
  } else if (arg === "--warmup") {
    warmupCount = Number(cliArgs[++i]);
  } else if (!arg.startsWith("-") && executableArg === undefined) {
    executableArg = arg;
  } else {
    throw new Error(`Unknown option: ${arg}`);
  }
}

const executable = executableArg
  ? resolve(executableArg)
  : fileURLToPath(new URL("../../target/release/sigo", import.meta.url));
const nearestRank = (samples, percentile) => samples[Math.ceil(samples.length * percentile) - 1];

async function measureOnce(root) {
  const stateDir = join(root, "state");
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    XDG_CONFIG_HOME: root,
    XDG_CACHE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_STATE_HOME: root,
    SIGO_STATE_DIR: stateDir,
    SIGO_PORT: "0",
    SIGO_CORE_SOCKETS: "[]",
  };
  let daemon;
  let client;
  const started = performance.now();
  try {
    daemon = runHostDaemon(env, 15_000, false, executable);
    await daemon.origin;
    client = await connectProtoLocalDaemon(stateDir);
    const hello = await client.hello();
    const elapsed = performance.now() - started;
    if (hello.protocolVersion < 1) {
      throw new Error(`Unexpected hello protocolVersion: ${hello.protocolVersion}`);
    }
    return elapsed;
  } finally {
    client?.close();
    await daemon?.stop().catch(() => undefined);
  }
}

// Prefer tmpfs (/dev/shm) on Linux so fresh SQLite/key fsyncs measure daemon startup rather than cloud-disk commit stalls.
const tempRoot = process.platform === "linux" && existsSync("/dev/shm") ? "/dev/shm" : "/tmp";
const root = mkdtempSync(join(tempRoot, "sigo-daemon-start-"));
try {
  for (let w = 0; w < warmupCount; w++) {
    const dir = mkdtempSync(join(root, "warmup-"));
    await measureOnce(dir);
  }

  const samples = [];
  for (let s = 0; s < sampleCount; s++) {
    const dir = mkdtempSync(join(root, "sample-"));
    samples.push(await measureOnce(dir));
  }
  samples.sort((a, b) => a - b);

  const p50 = nearestRank(samples, 0.5);
  const p95 = nearestRank(samples, 0.95);
  const max = samples[samples.length - 1];
  const passed = p95 <= budgetP95Ms;

  console.log(
    `Sigo daemon start->hello on ${process.platform}/${process.arch}, ${statSync(executable).size} bytes.`,
  );
  console.log(
    `Fresh state per launch. ${sampleCount} serial launches${warmupCount ? ` (${warmupCount} warm-up excluded)` : ""}, nearest-rank percentiles:`,
  );
  console.log(
    `  start->hello: p50=${p50.toFixed(2)} ms  p95=${p95.toFixed(2)} ms (budget <= ${budgetP95Ms} ms)  max=${max.toFixed(2)} ms  [${passed ? "PASS" : "FAIL"}]`,
  );
  if (!passed) {
    process.exitCode = 1;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
