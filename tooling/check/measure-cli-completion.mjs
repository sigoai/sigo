import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  publishCompletionScope,
  saveCompletionComputers,
  saveRemoteAgentNames,
} from "../../apps/cli/src/completion-cache.ts";
import { localAgentCacheFile, writeCliCache } from "../../apps/host-daemon/src/cli-cache.ts";
import { openWorkspaceReplicaStore } from "../../apps/host-daemon/src/workspace-replica-store.ts";
import {
  readAccountLinkSnapshot,
  saveAccountLink,
} from "../../contexts/environment/src/infrastructure/account-link.ts";

const executable = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL("../../apps/cli/dist-bin/sigo", import.meta.url));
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
const budgetMs = 50;
const sampleCount = 30;
const now = Date.now();

function seedCache() {
  publishCompletionScope(state, scope);
  saveAccountLink(state, scope);
  saveCompletionComputers(state, scope, [
    { id: "computer", name: "Build station", local: true },
    { id: "remote", name: "Remote station", generation: "generation", local: false },
  ]);
  const link = readAccountLinkSnapshot(state)?.link;
  if (!link) throw new Error("Could not seed the local Computer link.");
  saveRemoteAgentNames(
    state,
    { ...scope, localLinkAt: link.linkedAt.getTime() },
    "remote",
    "generation",
    [{ name: "Review Agent", selector: "remote:core//.t1" }],
  );
  writeCliCache(state, localAgentCacheFile, {
    observedAt: now,
    agents: [{ name: "Build agent", needsYou: true }],
  });
  const store = openWorkspaceReplicaStore(state);
  try {
    store.saveCatalog(scope, [
      {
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
      },
    ]);
    const entries = Array.from({ length: 500 }, (_, index) => {
      const number = index + 1;
      const id = "task-" + number;
      return {
        id,
        collection: "tasks",
        number,
        data: { id, number, title: "Reconcile invoices " + number, deletedAt: null },
      };
    });
    if (store.applySnapshot(scope, "payments", 1, entries, { key: "PAY", role: "owner" }) !== "ok")
      throw new Error("Could not seed the Task replica.");
  } finally {
    store.close();
  }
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

try {
  seedCache();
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
  const lines = [
    `Sigo completion on ${process.platform}/${process.arch}, ${sampleCount} serial compiled launches per resource.`,
    `The first binary launch took ${first.toFixed(1)} ms. Steady-state medians include process startup and local cache reads.`,
  ];
  for (const { args, expected } of lanes) {
    const samples = Array.from({ length: sampleCount }, () => sample(args, expected)).sort(
      (first, second) => first - second,
    );
    const median = samples[Math.ceil(sampleCount / 2) - 1];
    const p95 = samples[Math.ceil(sampleCount * 0.95) - 1];
    lines.push(
      `${args[1]} (${args[0]}): p50=${median.toFixed(1)} ms, p95=${p95.toFixed(1)} ms (budget ${budgetMs} ms p50)`,
    );
    if (median > budgetMs) process.exitCode = 1;
  }
  const summary = lines.join("\n") + "\n";
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n    " + lines.join("\n    ") + "\n");
} finally {
  rmSync(home, { recursive: true, force: true });
}
