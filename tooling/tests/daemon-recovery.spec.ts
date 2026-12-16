import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

const doctorSchema = z.object({
  schemaVersion: z.literal(1),
  type: z.literal("doctor"),
  checks: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["pass", "fail", "skip"]),
      code: z.string(),
      message: z.string().min(1),
      next: z.string().min(1).optional(),
    }),
  ),
});

const failedHealthSchema = z.object({
  schemaVersion: z.literal(1),
  outcome: z.literal("failed"),
  version: z.string().min(1),
  code: z.string().optional(),
  message: z.string().min(1),
  consecutiveFailures: z.number().int().positive(),
  firstFailureAt: z.number().int().nonnegative(),
  lastFailureAt: z.number().int().nonnegative(),
});

test("managed daemon isolates a corrupt non-core store and reports degraded module and recovery in doctor", async () => {
  const root = mkdtempSync(join("/tmp", "sigo-degraded-"));
  const state = join(root, "state");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  chmodSync(state, 0o700);

  const corruptStore = join(state, "bots.sqlite");
  writeFileSync(corruptStore, "not-a-valid-sqlite-database-header");

  const env = {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: state,
    HC_SOCKET: join(root, "missing-core.sock"),
    SIGO_DAEMON_MANAGED: "1",
  };

  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    daemon = runHostDaemon(env, 10_000, true);
    await daemon.origin;

    const result = runSigoCapture(env, ["doctor", "--offline", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    const parsed = doctorSchema.parse(JSON.parse(result.stdout));
    const checks = Object.fromEntries(parsed.checks.map((check) => [check.id, check]));

    expect(checks).toMatchObject({
      daemon: { status: "pass", code: "running" },
      startup: { status: "pass", code: "serving" },
      bots_store: {
        status: "fail",
        code: "store_degraded",
        next: expect.stringContaining("bots.sqlite"),
      },
    });

    const human = runSigoCapture(env, ["doctor", "--offline"]);
    expect(human.code).toBe(1);
    expect(human.stdout).toContain("bots_store");
    expect(human.stdout).toContain("bots.sqlite");
  } finally {
    await daemon?.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("managed daemon records fatal corrupt lock store failures, backs off exponentially, and surfaces crash loop in doctor", () => {
  const root = mkdtempSync(join("/tmp", "sigo-backoff-"));
  const state = join(root, "state");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  chmodSync(state, 0o700);

  // Corrupt the core single-instance lock store so startup cannot safely proceed.
  writeFileSync(join(state, "instance.lock"), "corrupt-instance-lock-header");

  const env = {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: state,
    HC_SOCKET: join(root, "missing-core.sock"),
    SIGO_DAEMON_MANAGED: "1",
    SIGO_DAEMON_RETRY_BASE_MS: "200",
    SIGO_DAEMON_RETRY_MAX_MS: "2000",
  };

  try {
    const durations: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const start = performance.now();
      const run = runSigoCapture(env, ["daemon", "run", "--json"]);
      const elapsed = performance.now() - start;
      durations.push(elapsed);
      expect(run.code).toBe(1);
      if (attempt >= 2) {
        expect(run.stderr).toContain(`failed to start ${attempt} times in a row`);
      }
    }

    // Backoff schedule with base=200ms: attempt 1 -> 0ms, attempt 2 -> 200ms, attempt 3 -> 600ms.
    expect(durations[1]!).toBeGreaterThanOrEqual(150);
    expect(durations[2]!).toBeGreaterThanOrEqual(500);
    expect(durations[2]!).toBeGreaterThan(durations[1]!);

    const healthPath = join(state, "daemon-health.json");
    expect(statSync(healthPath).mode & 0o777).toBe(0o600);
    const health = failedHealthSchema.parse(JSON.parse(readFileSync(healthPath, "utf8")));
    expect(health.consecutiveFailures).toBe(3);
    expect(health.code).toBe("store_corrupt");

    const doctor = runSigoCapture(env, ["doctor", "--offline", "--json"]);
    expect(doctor.code).toBe(1);
    expect(doctor.stderr).toBe("");
    const parsed = doctorSchema.parse(JSON.parse(doctor.stdout));
    const checks = Object.fromEntries(parsed.checks.map((check) => [check.id, check]));
    expect(checks.startup).toMatchObject({
      status: "fail",
      code: "startup_failing",
      message: expect.stringContaining("failed to start 3 times"),
      next: "sigo daemon logs",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
