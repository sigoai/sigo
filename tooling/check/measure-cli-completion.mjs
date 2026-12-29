import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

let executableArg;
let budgetMs = 50;
let deltaBudgetMs = 5;
let sampleCount = 30;
let baselineArg;

const cliArgs = process.argv.slice(2);
for (let i = 0; i < cliArgs.length; i++) {
  const arg = cliArgs[i];
  if (arg === "--budget-p50") {
    budgetMs = Number(cliArgs[++i]);
  } else if (arg === "--delta-budget-p50") {
    deltaBudgetMs = Number(cliArgs[++i]);
  } else if (arg === "--samples") {
    sampleCount = Number(cliArgs[++i]);
  } else if (arg === "--baseline") {
    baselineArg = cliArgs[++i];
  } else if (!arg.startsWith("-") && executableArg === undefined) {
    executableArg = arg;
  } else {
    throw new Error(`Unknown option: ${arg}`);
  }
}

const executable = executableArg
  ? resolve(executableArg)
  : fileURLToPath(new URL("../../target/release/sigo", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "sigo-completion-"));
const state = join(home, "state");
const scope = { service: "http://127.0.0.1:1", accountId: "sample-account", receiptId: "legacy" };
const env = {
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: home,
  XDG_CACHE_HOME: home,
  XDG_DATA_HOME: home,
  XDG_RUNTIME_DIR: home,
  XDG_STATE_HOME: home,
  SIGO_STATE_DIR: state,
  SIGO_SERVICE_ORIGIN: scope.service,
};
const now = Date.now();
const FLOOR_FALLBACK_THRESHOLD_MS = 2;

function resolveBaseline(workDir) {
  if (!baselineArg) return undefined;
  if (baselineArg !== "auto") return resolve(baselineArg);
  if (process.platform === "linux") return "/bin/true";
  const source = join(workDir, "trivial.c");
  const binary = join(workDir, "trivial");
  writeFileSync(source, "int main(void) { return 0; }\n");
  try {
    execFileSync("cc", ["-O2", source, "-o", binary], { stdio: "ignore" });
    return binary;
  } catch {
    return "/usr/bin/true";
  }
}

function hashedCacheFile(prefix, parts) {
  const digest = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${prefix}-${digest}.json`;
}

function writeCacheJson(cacheDir, fileName, payload) {
  const path = join(cacheDir, fileName);
  writeFileSync(path, JSON.stringify(payload), { mode: 0o600 });
  chmodSync(path, 0o600);
}

function seedCache() {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  chmodSync(state, 0o700);
  const cacheDir = join(state, "cli-cache");
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  chmodSync(cacheDir, 0o700);

  // Seed scope, computers, remote agents, and local agents matching crates/sigo-cli/src/completion.rs.
  writeCacheJson(cacheDir, hashedCacheFile("scope", [scope.service]), {
    accountId: scope.accountId,
    receiptId: scope.receiptId,
  });
  writeCacheJson(
    cacheDir,
    hashedCacheFile("computers", [scope.service, scope.accountId, scope.receiptId]),
    {
      observedAt: now,
      computers: [
        { id: "computer", name: "Build station", local: true },
        { id: "remote", name: "Remote station", generation: "generation", local: false },
      ],
    },
  );
  writeCacheJson(
    cacheDir,
    hashedCacheFile("remote-agents", [
      scope.service,
      scope.accountId,
      scope.receiptId,
      String(now),
      "remote",
      "generation",
    ]),
    {
      observedAt: now,
      agents: [{ name: "Review Agent", selector: "remote:core//.t1" }],
    },
  );
  writeCacheJson(cacheDir, "local-agents.json", {
    observedAt: now,
    agents: [{ name: "Build agent", needsYou: true }],
  });

  // Seed environment.sqlite with account_link so remote-agents scope resolves local_link_at.
  const envDbPath = join(state, "environment.sqlite");
  {
    using envDb = new DatabaseSync(envDbPath);
    envDb.exec(`
      CREATE TABLE account_link (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        service TEXT NOT NULL,
        account_id TEXT NOT NULL,
        linked_at INTEGER NOT NULL,
        unlinked_at INTEGER
      );
    `);
    envDb
      .prepare(
        "INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at) VALUES (1, ?, ?, ?, NULL)",
      )
      .run(scope.service, scope.accountId, now);
  }
  chmodSync(envDbPath, 0o600);

  // Seed workspace-replica.sqlite matching crates/sigo-workspace-replica/src/store.
  const replicaDbPath = join(state, "workspace-replica.sqlite");
  {
    using replicaDb = new DatabaseSync(replicaDbPath);
    const scopeId = JSON.stringify([scope.service, scope.accountId]);
    replicaDb.exec(`
      CREATE TABLE replica_scopes (
        id TEXT PRIMARY KEY,
        service TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        default_id TEXT
      );
      CREATE TABLE replica_workspaces (
        scope_id TEXT NOT NULL REFERENCES replica_scopes(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (scope_id, id)
      );
      CREATE TABLE replica_revoked_receipts (
        scope_id TEXT NOT NULL,
        receipt_id TEXT NOT NULL,
        PRIMARY KEY (scope_id, receipt_id)
      );
      CREATE TABLE replica_sync (
        scope_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        synced_at INTEGER NOT NULL,
        PRIMARY KEY (scope_id, workspace_id)
      );
      CREATE TABLE replica_entities (
        scope_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        number INTEGER,
        data TEXT NOT NULL,
        PRIMARY KEY (scope_id, workspace_id, collection, id)
      );
      CREATE INDEX replica_entity_number
        ON replica_entities(scope_id, workspace_id, collection, number);
    `);
    replicaDb
      .prepare(
        "INSERT INTO replica_scopes (id, service, synced_at, default_id) VALUES (?, ?, ?, ?)",
      )
      .run(scopeId, scope.service, now, "payments");
    replicaDb.prepare("INSERT INTO replica_workspaces (scope_id, id, data) VALUES (?, ?, ?)").run(
      scopeId,
      "payments",
      JSON.stringify({
        id: "payments",
        name: "Payments",
        key: "PAY",
        version: 1,
        color: "tile-1",
        role: "owner",
        memberCount: 1,
        membersCanInvite: true,
        canInvite: true,
        createdAt: now,
        updatedAt: now,
      }),
    );
    replicaDb
      .prepare(
        "INSERT INTO replica_sync (scope_id, workspace_id, seq, synced_at) VALUES (?, ?, ?, ?)",
      )
      .run(scopeId, "payments", 1, now);
    const insertEntity = replicaDb.prepare(
      "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data) VALUES (?, ?, 'tasks', ?, ?, ?)",
    );
    replicaDb.exec("BEGIN");
    for (let index = 0; index < 500; index++) {
      const number = index + 1;
      const id = `task-${number}`;
      insertEntity.run(
        scopeId,
        "payments",
        id,
        number,
        JSON.stringify({ id, number, title: `Reconcile invoices ${number}`, deletedAt: null }),
      );
    }
    replicaDb.exec("COMMIT");
  }
  chmodSync(replicaDbPath, 0o600);
}

function sample(args, expected) {
  const start = performance.now();
  const result = spawnSync(executable, ["__complete", ...args], {
    cwd: home,
    env,
    encoding: "utf8",
    timeout: 5_000,
  });
  const elapsed = performance.now() - start;
  if (result.status !== 0 || result.stdout !== expected || result.stderr !== "")
    throw new Error(
      `sigo __complete ${args.join(" ")} exited ${result.status}: ${result.error?.message ?? result.stderr + result.stdout}`,
    );
  return elapsed;
}

function sampleBaseline(baseline) {
  const start = performance.now();
  const result = spawnSync(baseline, [], {
    cwd: home,
    env,
    encoding: "utf8",
    timeout: 5_000,
  });
  const elapsed = performance.now() - start;
  if (result.status !== 0) {
    throw new Error(`${baseline} exited ${result.status}`);
  }
  return elapsed;
}

function percentile(values, share) {
  const sorted = values.toSorted((first, second) => first - second);
  return sorted[Math.ceil(values.length * share) - 1];
}

/** Runs one resource `sampleCount` times and says whether its median is over the budget. */
function measureLane({ args, expected }, baseline) {
  const samples = [];
  const floors = [];
  const deltas = [];
  for (let i = 0; i < sampleCount; i++) {
    const floor = baseline ? sampleBaseline(baseline) : 0;
    const measured = sample(args, expected);
    floors.push(floor);
    samples.push(measured);
    deltas.push(measured - floor);
  }
  const median = percentile(samples, 0.5);
  const name = `${args[1]} (${args[0]}): p50=${median.toFixed(2)} ms, p95=${percentile(samples, 0.95).toFixed(2)} ms`;
  if (!baseline) return { line: `${name} (budget ${budgetMs} ms p50)`, over: median > budgetMs };
  const floorP50 = percentile(floors, 0.5);
  const floorText = `${name} | floor p50=${floorP50.toFixed(2)} ms`;
  if (floorP50 <= FLOOR_FALLBACK_THRESHOLD_MS)
    return { line: `${floorText} (budget ${budgetMs} ms p50)`, over: median > budgetMs };
  const deltaP50 = percentile(deltas, 0.5);
  return {
    line: `${floorText} (> ${FLOOR_FALLBACK_THRESHOLD_MS} ms), paired delta p50=${deltaP50.toFixed(2)} ms (budget ${deltaBudgetMs} ms p50)`,
    over: deltaP50 > deltaBudgetMs,
  };
}

try {
  seedCache();
  const baseline = resolveBaseline(home);
  const lanes = [
    { args: ["bash", "computer", "view", "Build"], expected: "Build station\n" },
    { args: ["zsh", "task", "view", "PAY-499"], expected: "PAY-499\tReconcile invoices 499\n" },
    { args: ["fish", "agent", "view", "Build"], expected: "Build agent\tBuild agent\n" },
    {
      args: ["zsh", "agent", "view", "--computer", "Remote station", "Review"],
      expected: "remote:core//.t1\tReview Agent\n",
    },
  ];
  const first = sample(lanes[0].args, lanes[0].expected);
  if (baseline) sampleBaseline(baseline);
  const lines = [
    `Sigo completion on ${process.platform}/${process.arch}, ${sampleCount} serial compiled launches per resource.`,
    `The first binary launch took ${first.toFixed(1)} ms. Steady-state medians include process startup and local cache reads.`,
  ];
  const slow = [];
  for (const lane of lanes) {
    const { line, over } = measureLane(lane, baseline);
    lines.push(line);
    if (over) slow.push(lane);
  }
  // A busy runner can push one median over the budget. A real regression is over it both times.
  for (const lane of slow) {
    const { line, over } = measureLane(lane, baseline);
    lines.push(`Measured again: ${line}${over ? " - over budget twice" : ""}`);
    if (over) process.exitCode = 1;
  }
  const summary = lines.join("\n") + "\n";
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n    " + lines.join("\n    ") + "\n");
} finally {
  rmSync(home, { recursive: true, force: true });
}
