import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { getCloudUsage, setAccountPlan } from "@sigo/cloud-environments/server";
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, test } from "vitest";

import { openDatabase } from "../src/database.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";

// The first schema had a `trial` plan with a monthly allowance. ADR-0046 replaced it with free, pro and max.

const NOW = Date.UTC(2026, 11, 25, 4);

describe("Cloud plan tier migration", () => {
  let mf: Miniflare;

  beforeEach(() => {
    mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: randomUUID() },
    });
  });

  afterEach(() => mf.dispose());

  test("moves trial accounts to Free, keeps paid plans, and refuses retired tiers", async () => {
    const d1 = await mf.getD1Database("DB");
    const files = migrationFiles();
    const at = files.findIndex((file) => file.startsWith("0034_"));
    assert.ok(at > 0);
    await applyMigrations(d1, files.slice(0, at));
    await d1.batch(
      [
        "INSERT INTO cloud_account_plans (account_id, plan, daily_limit_seconds, updated_at) VALUES ('leen', 'trial', 36000, 1), ('mei', 'pro', 7200, 2)",
        "INSERT INTO cloud_runtime_buckets (id, account_id, day, plan, limit_seconds, used_seconds, updated_at) VALUES ('leen:2026-12-25', 'leen', '2026-12-25', 'trial', 36000, 60, 1), ('mei:2026-12-25', 'mei', '2026-12-25', 'pro', 7200, 600, 2)",
      ].map((statement) => d1.prepare(statement)),
    );

    await applyMigrations(d1, files.slice(at));

    const db = openDatabase(d1);
    const trial = await getCloudUsage(db, "leen", NOW);
    assert.deepEqual(
      [trial.plan, trial.limitSeconds, trial.usedSeconds, trial.exhausted],
      ["free", 0, 0, true],
    );
    const paid = await getCloudUsage(db, "mei", NOW);
    assert.deepEqual([paid.plan, paid.limitSeconds, paid.usedSeconds], ["pro", 7200, 600]);

    await setAccountPlan(db, { accountId: "leen", plan: "max" }, NOW);
    assert.equal((await getCloudUsage(db, "leen", NOW)).plan, "max");
    for (const table of ["cloud_account_plans", "cloud_runtime_buckets"]) {
      await assert.rejects(d1.prepare(`UPDATE ${table} SET plan = 'trial'`).run(), /CHECK/);
    }
  });
});
