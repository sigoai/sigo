import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  linkEnvironment,
  listAccountEnvironments,
  listEnvironmentLinks,
  MAX_ENVIRONMENTS,
} from "@sigo/relay/server";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, test } from "vitest";

import { openDatabase, type Database } from "../src/database.ts";
import { applyMigrations } from "./d1.ts";

const key = (seed: string) => seed.padEnd(87, "k");

describe("environment_links on D1", () => {
  let mf: Miniflare;
  let db: Database;

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: randomUUID() },
    });
    const d1 = await mf.getD1Database("DB");
    await applyMigrations(d1);
    // Miniflare returns a workers-types D1Database proxy with the same shape as the binding inside a Worker.
    db = openDatabase(d1);
  });

  afterAll(() => mf.dispose());

  beforeEach(async () => {
    await (await mf.getD1Database("DB")).exec("DELETE FROM environment_links");
  });

  test("同一环境用同一 key 重复登记保持幂等", async () => {
    const input = {
      accountId: "a",
      environmentId: randomUUID(),
      publicKey: key("a"),
      origin: { kind: "cloud" } as const,
    };
    assert.equal(await linkEnvironment(db, input), "linked");
    assert.equal(await linkEnvironment(db, input), "linked");
    assert.deepEqual(await listEnvironmentLinks(db, "a"), [input.environmentId]);
  });

  test("环境不能换 key 重链，也不能被其他账号登记", async () => {
    const environmentId = randomUUID();
    await linkEnvironment(db, {
      accountId: "a",
      environmentId,
      publicKey: key("a"),
      origin: { kind: "cloud" },
    });
    assert.equal(
      await linkEnvironment(db, {
        accountId: "a",
        environmentId,
        publicKey: key("b"),
        origin: { kind: "cloud" },
      }),
      "key_changed",
    );
    assert.equal(
      await linkEnvironment(db, {
        accountId: "b",
        environmentId,
        publicKey: key("a"),
        origin: { kind: "cloud" },
      }),
      "other_account",
    );
    assert.deepEqual(await listEnvironmentLinks(db, "b"), []);
  });

  test("并发登记不会超出账号配额，且不影响其他账号", async () => {
    const results = await Promise.all(
      Array.from({ length: MAX_ENVIRONMENTS + 8 }, () =>
        linkEnvironment(db, {
          accountId: "a",
          environmentId: randomUUID(),
          publicKey: key("a"),
          origin: { kind: "cloud" },
        }),
      ),
    );
    assert.equal(results.filter((r) => r === "linked").length, MAX_ENVIRONMENTS);
    assert.equal(results.filter((r) => r === "quota_reached").length, 8);
    assert.equal((await listEnvironmentLinks(db, "a")).length, MAX_ENVIRONMENTS);
    assert.equal(
      await linkEnvironment(db, {
        accountId: "b",
        environmentId: randomUUID(),
        publicKey: key("b"),
        origin: { kind: "cloud" },
      }),
      "linked",
    );
  });

  test("账号配额由调用方传入，并发登记同样不超额；重新登记更新名字", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        linkEnvironment(db, {
          accountId: "c",
          environmentId: randomUUID(),
          publicKey: key("c"),
          origin: { kind: "cloud" },
          name: "box",
          quota: 3,
        }),
      ),
    );
    assert.equal(results.filter((r) => r === "linked").length, 3);
    const first = (await listAccountEnvironments(db, "c")).find(({ name }) => name === "box");
    assert.ok(first);
    assert.equal(
      await linkEnvironment(db, {
        accountId: "c",
        environmentId: first.environmentId,
        publicKey: key("c"),
        origin: { kind: "cloud" },
        name: "renamed",
        quota: 3,
      }),
      "linked",
    );
    const names = (await listAccountEnvironments(db, "c")).map(({ name }) => name);
    assert.deepEqual(
      names.toSorted((a, b) => String(a).localeCompare(String(b))),
      ["box 2", "box 3", "renamed"],
    );
  });
});
