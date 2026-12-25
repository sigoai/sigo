import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { accountEnvironmentsSchema, environmentNameSchema } from "@sigo/relay/contract";
import { linkEnvironment, listAccountEnvironments, renameEnvironment } from "@sigo/relay/server";
import { Miniflare } from "miniflare";
import { afterEach, describe, test } from "vitest";

import { openDatabase } from "../src/database.ts";
import { createTestAccount, type TestAccount } from "./accounts.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";
import {
  createEnvironment,
  link,
  readLinkTag,
  signedRequest,
  unlink,
  type TestEnvironment,
} from "./environments.ts";
import { startService, type TestService } from "./service.ts";

const PATH = "/v1/account/environments";
const FAMILY = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";

describe("the name of a computer", () => {
  let service: TestService;
  afterEach(() => service.dispose());

  async function start() {
    service = await startService();
    return createTestAccount(await service.d1());
  }

  async function nameOf(account: TestAccount, environment: TestEnvironment) {
    const response = await service.fetch(PATH, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    const { environments } = accountEnvironmentsSchema.parse(await response.json());
    return environments.find(({ id }) => id === environment.id)?.name;
  }

  async function rename(account: TestAccount, environment: TestEnvironment, name: string) {
    const response = await service.fetch(`${PATH}/${environment.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
        "If-Match": await readLinkTag(service, account, environment.id),
      },
      body: JSON.stringify({ name }),
    });
    return response.status;
  }

  async function linkAs(account: TestAccount, name: string, environment = createEnvironment()) {
    assert.equal((await link(service, account, environment, name)).status, 200);
    return environment;
  }

  test("chosen by the user survives linking again, whatever the daemon reports", async () => {
    const owner = await start();
    const mac = await linkAs(owner, "MacBook Pro");
    assert.equal(await rename(owner, mac, "Studio"), 204);
    await linkAs(owner, "MacBook Pro", mac);
    assert.equal(await nameOf(owner, mac), "Studio");
    await linkAs(owner, "Ada's MacBook", mac);
    assert.equal(await nameOf(owner, mac), "Studio");
  });

  test("follows the computer until the user chooses one", async () => {
    const owner = await start();
    const mac = await linkAs(owner, "MacBook Pro");
    await linkAs(owner, "Ada's MacBook", mac);
    assert.equal(await nameOf(owner, mac), "Ada's MacBook");
  });

  test("gets a number when an earlier computer has it, and keeps the number", async () => {
    const owner = await start();
    const first = await linkAs(owner, "MacBook Pro");
    const second = await linkAs(owner, "MacBook Pro");
    assert.equal(await nameOf(owner, first), "MacBook Pro");
    assert.equal(await nameOf(owner, second), "MacBook Pro 2");

    assert.equal((await unlink(service, owner, first.id)).status, 204);
    assert.equal(await nameOf(owner, second), "MacBook Pro 2");
    await linkAs(owner, "MacBook Pro", second);
    assert.equal(await nameOf(owner, second), "MacBook Pro 2");

    const third = await linkAs(owner, "MacBook Pro");
    assert.equal(await nameOf(owner, third), "MacBook Pro");

    // Another account is not affected.
    const other = await createTestAccount(await service.d1());
    const theirs = await linkAs(other, "MacBook Pro");
    assert.equal(await nameOf(other, theirs), "MacBook Pro");
  });

  test("gets a number when the user chooses one that is taken", async () => {
    const owner = await start();
    await linkAs(owner, "Studio");
    const mac = await linkAs(owner, "MacBook Pro");
    assert.equal(await rename(owner, mac, "Studio"), 204);
    assert.equal(await nameOf(owner, mac), "Studio 2");
    // Choosing it again changes nothing, and neither does linking again.
    assert.equal(await rename(owner, mac, "Studio"), 204);
    await linkAs(owner, "MacBook Pro", mac);
    assert.equal(await nameOf(owner, mac), "Studio 2");
  });

  test("stays within 64 characters and never splits one when it gets a number", async () => {
    await start();
    const cases: [name: string, numbered: string][] = [
      ["\u7535".repeat(64), `${"\u7535".repeat(62)} 2`],
      ["\u{1f600}".repeat(64), `${"\u{1f600}".repeat(62)} 2`],
      // A family of 5 code points at the end does not fit beside the number, so all of it goes.
      [`${"a".repeat(59)}${FAMILY}`, `${"a".repeat(59)} 2`],
    ];
    for (const [name, numbered] of cases) {
      const owner = await createTestAccount(await service.d1());
      await linkAs(owner, name);
      const later = await linkAs(owner, name);
      assert.equal(await nameOf(owner, later), numbered);
      assert.equal(await rename(owner, later, numbered), 204);
    }
  });

  test("is told to the computer itself, and only to it", async () => {
    const owner = await start();
    await linkAs(owner, "MacBook Pro");
    const mac = await linkAs(owner, "MacBook Pro");
    const path = `${PATH}/${mac.id}/name`;
    const response = await signedRequest(service, mac, "GET", path);
    assert.equal(response.status, 200);
    assert.deepEqual(environmentNameSchema.parse(await response.json()), { name: "MacBook Pro 2" });

    assert.equal((await signedRequest(service, createEnvironment(), "GET", path)).status, 401);
    assert.equal((await service.fetch(path)).status, 401);
    assert.equal((await unlink(service, owner, mac.id)).status, 204);
    assert.equal((await signedRequest(service, mac, "GET", path)).status, 404);
  });
});

describe("names on D1", () => {
  async function withDatabase(
    run: (d1: Awaited<ReturnType<Miniflare["getD1Database"]>>) => Promise<void>,
  ) {
    const mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: randomUUID() },
    });
    try {
      await run(await mf.getD1Database("DB"));
    } finally {
      await mf.dispose();
    }
  }

  test("computers that link or are renamed at the same time get different names", async () => {
    await withDatabase(async (d1) => {
      await applyMigrations(d1);
      const db = openDatabase(d1);
      const environments = Array.from({ length: 8 }, createEnvironment);
      const linked = await Promise.all(
        environments.map(({ id, publicKey, origin }) =>
          linkEnvironment(db, {
            accountId: "a",
            environmentId: id,
            publicKey,
            origin,
            name: "box",
          }),
        ),
      );
      assert.deepEqual(new Set(linked), new Set(["linked"]));
      const names = async () =>
        (await listAccountEnvironments(db, "a"))
          .map(({ name }) => String(name))
          .toSorted((a, b) => a.localeCompare(b));
      const numbered = (base: string) => [
        base,
        ...[2, 3, 4, 5, 6, 7, 8].map((n) => `${base} ${n}`),
      ];
      assert.deepEqual(await names(), numbered("box"));

      const rows = await listAccountEnvironments(db, "a");
      await Promise.all(
        rows.map((row) => renameEnvironment(db, "a", row.environmentId, row.generation, "vm")),
      );
      assert.deepEqual(await names(), numbered("vm"));
    });
  });

  test("a computer that shares its name since before names were unique gets a number when it links", async () => {
    await withDatabase(async (d1) => {
      await applyMigrations(d1);
      const db = openDatabase(d1);
      const [first, second] = [createEnvironment(), createEnvironment()];
      // The old Worker writes only `name`, also for a short time after the migration.
      for (const [position, { id, publicKey }] of [first, second].entries())
        await d1
          .prepare(
            "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at, generation) VALUES (?, 'a', ?, 'Studio', ?, ?)",
          )
          .bind(id, publicKey, 1000 + position, randomUUID())
          .run();
      const { id, publicKey, origin } = second;
      const input = { accountId: "a", environmentId: id, publicKey, origin, name: "Mac" };
      assert.equal(await linkEnvironment(db, input), "linked");
      const names = (await listAccountEnvironments(db, "a")).map(({ name }) => name);
      assert.deepEqual(names, ["Studio", "Studio 2"]);
    });
  });

  test("the migration keeps every name as the user's and numbers the later duplicates", async () => {
    await withDatabase(async (d1) => {
      const files = migrationFiles();
      const index = files.findIndex((file) => file.endsWith("_environment_link_names.sql"));
      assert.ok(index > 0);
      await applyMigrations(d1, files.slice(0, index));
      const rows: [account: string, name: string | null, shown: string | null][] = [
        ["a", "MacBook Pro", "MacBook Pro"],
        ["a", "MacBook Pro", "MacBook Pro 3"],
        ["a", "MacBook Pro 2", "MacBook Pro 2"],
        ["a", "MacBook Pro", "MacBook Pro 4"],
        ["a", "\u{1f600}".repeat(64), "\u{1f600}".repeat(64)],
        ["a", "\u{1f600}".repeat(64), `${"\u{1f600}".repeat(62)} 2`],
        ["a", null, null],
        ["a", null, null],
        ["b", "MacBook Pro", "MacBook Pro"],
      ];
      const environments = rows.map(([accountId, name, shown], position) => {
        const { id, publicKey, origin } = createEnvironment();
        return { id, publicKey, origin, accountId, name, shown, position };
      });
      for (const { id, accountId, publicKey, name, position } of environments)
        await d1
          .prepare(
            "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at, generation) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(id, accountId, publicKey, name, 1000 + position, randomUUID())
          .run();
      await applyMigrations(d1, files.slice(index));

      const db = openDatabase(d1);
      const shown = async (accountId: string) =>
        (await listAccountEnvironments(db, accountId)).map(({ name }) => name);
      const expected = (accountId: string) =>
        environments.filter((row) => row.accountId === accountId).map((row) => row.shown);
      assert.deepEqual(await shown("a"), expected("a"));
      assert.deepEqual(await shown("b"), expected("b"));

      // The migration cannot tell a rename from a reported name, so linking again changes neither.
      for (const { id, accountId, publicKey, origin, name } of environments)
        if (name !== null)
          await linkEnvironment(db, {
            accountId,
            environmentId: id,
            publicKey,
            origin,
            name: "New default",
          });
      assert.deepEqual(await shown("a"), expected("a"));
      assert.deepEqual(await shown("b"), expected("b"));
    });
  });
});
