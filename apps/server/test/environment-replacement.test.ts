// ADR-0100: one link per computer in an Account, on the built API and Relay Workers.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";

import {
  accountEnvironmentsSchema,
  environmentLinkErrorSchema,
  environmentLinkStatusSchema,
  type ActiveComputer,
} from "@sigo/relay/contract";
import { Miniflare } from "miniflare";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";
import {
  createEnvironment,
  link as postLink,
  reportOrigin,
  unlink,
  type TestEnvironment,
} from "./environments.ts";
import { connect, hostDaemonPath, openSocket, RELAY_PROTOCOL } from "./host-daemon.ts";
import { startService, type ServiceOptions, type TestService } from "./service.ts";

const SUPERSEDED = { code: 4409, reason: "superseded" };

/** Each makes one D1 write of a replacement fail. */
const triggers = {
  "marking the old link":
    "CREATE TRIGGER interrupt BEFORE UPDATE OF unlinking ON environment_links WHEN new.unlinking BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
  "writing the new link":
    "CREATE TRIGGER interrupt BEFORE DELETE ON environment_links BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
};

describe("one link per computer", () => {
  let service: TestService;
  let owner: TestAccount;
  afterEach(() => service.dispose());

  async function start(options: ServiceOptions = {}) {
    service = await startService(options);
    owner = await createTestAccount(await service.d1());
  }

  function link(environment: TestEnvironment, options: { name?: string; replaces?: string } = {}) {
    return postLink(service, owner, environment, options.name, undefined, options.replaces);
  }

  async function list(account = owner) {
    const response = await service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    return accountEnvironmentsSchema.parse(await response.json()).environments;
  }

  async function ids(account = owner) {
    return (await list(account)).map(({ id }) => id);
  }

  async function row(environment: TestEnvironment) {
    const found = (await list()).find(({ id }) => id === environment.id);
    assert.ok(found?.generation, "expected a listed computer");
    return { ...found, generation: found.generation };
  }

  /** The same computer after its state directory was reset: new identity, same host key. */
  function reinstalled(environment: TestEnvironment): TestEnvironment {
    return { ...createEnvironment(), origin: environment.origin };
  }

  /** Link and let the daemon come online once, then go offline. */
  async function linkOffline(environment: TestEnvironment, name?: string) {
    assert.equal((await link(environment, name === undefined ? {} : { name })).status, 200);
    const socket = await connect(service, environment);
    socket.close();
    await socket.closed;
    await expectOffline(environment);
  }

  async function expectOffline(environment: TestEnvironment) {
    const deadline = Date.now() + 5000;
    while ((await row(environment)).online) {
      assert.ok(Date.now() < deadline, "the computer stayed online");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  function activeComputer(result: { status: number; body: unknown }): ActiveComputer {
    assert.equal(result.status, 409);
    const error = environmentLinkErrorSchema.parse(result.body);
    assert.ok(error.error === "computer_active", `unexpected ${error.error}`);
    return error.computer;
  }

  async function linkStatus(environment: TestEnvironment, account = owner) {
    const response = await service.fetch("/v1/environment-link", {
      method: "POST",
      body: JSON.stringify({ environmentId: environment.id, accountId: account.accountId }),
    });
    assert.equal(response.status, 200);
    return environmentLinkStatusSchema.parse(await response.json());
  }

  async function run(statement: string, ...values: unknown[]) {
    const d1 = await service.d1();
    await d1
      .prepare(statement)
      .bind(...values)
      .run();
  }

  async function rename(environment: TestEnvironment, name: string) {
    const response = await service.fetch(`/v1/account/environments/${environment.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
        "If-Match": `"${(await row(environment)).generation}"`,
      },
      body: JSON.stringify({ name }),
    });
    assert.equal(response.status, 204);
  }

  async function shown(environment: TestEnvironment) {
    return (await row(environment)).name;
  }

  /** Put the row back into the state that a link from before origins has. */
  function forgetOrigin(environment: TestEnvironment) {
    return run(
      "UPDATE environment_links SET origin_kind = NULL, host_key = NULL, origin_label = NULL WHERE environment_id = ?",
      environment.id,
    );
  }

  test("a reinstall takes the row, the name, and the quota slot of its offline predecessor", async () => {
    await start({ bindings: { SIGO_ENVIRONMENT_QUOTA: "2" } });
    const other = createEnvironment();
    assert.equal((await link(other)).status, 200);
    const old = createEnvironment();
    await linkOffline(old, "Studio Mac");
    await run(
      "INSERT INTO push_registrations (environment_id, device, token, platform, registered_at) VALUES (?, 'phone', 'ExponentPushToken[x]', 'ios', 1)",
      old.id,
    );

    const next = reinstalled(old);
    assert.equal((await link(next, { name: "Studio Mac" })).status, 200);
    assert.deepEqual(new Set(await ids()), new Set([other.id, next.id]));
    const replaced = await row(next);
    assert.equal(replaced.name, "Studio Mac");
    assert.equal(replaced.publicKey, next.publicKey);
    assert.equal(replaced.duplicateOf, undefined);
    const registrations = await (
      await service.d1()
    )
      .prepare("SELECT count(*) AS total FROM push_registrations")
      .first("total");
    assert.equal(registrations, 0);

    // A different computer still needs a slot of its own.
    assert.equal((await link(createEnvironment())).status, 403);
    (await connect(service, next)).close();
  });

  test("a replacement keeps the name of the user with its number, and a default name follows the computer", async () => {
    await start({ bindings: { SIGO_ENVIRONMENT_QUOTA: "9" } });
    /** Replace an offline link twice, so that the second one starts from what the first carried over. */
    const replaceTwice = async (environment: TestEnvironment, reported: string) => {
      const next = reinstalled(environment);
      await linkOffline(next, reported);
      const last = reinstalled(environment);
      await linkOffline(last, reported);
      return last;
    };

    const first = createEnvironment();
    await linkOffline(first, "Studio");
    const renamed = createEnvironment();
    await linkOffline(renamed, "MacBook Pro");
    await rename(renamed, "Studio");
    assert.equal(await shown(renamed), "Studio 2");
    const kept = await replaceTwice(renamed, "Ada's MacBook");
    assert.equal(await shown(kept), "Studio 2");

    // The number stays when the computer that caused it is gone.
    assert.equal((await unlink(service, owner, first.id)).status, 204);
    assert.equal(await shown(await replaceTwice(kept, "Ada's MacBook")), "Studio 2");

    const plain = createEnvironment();
    await linkOffline(plain, "MacBook Pro");
    const numbered = createEnvironment();
    await linkOffline(numbered, "MacBook Pro");
    const again = await replaceTwice(numbered, "MacBook Pro");
    assert.equal(await shown(again), "MacBook Pro 2");
    assert.equal(await shown(await replaceTwice(again, "Mac mini")), "Mac mini");
    // A replaced link does not count as another computer with that name.
    assert.equal(await shown(await replaceTwice(plain, "MacBook Pro")), "MacBook Pro");
  });

  test("a new identity gets no access that was given to the old one", async () => {
    await start();
    const old = createEnvironment();
    await linkOffline(old);
    const next = reinstalled(old);
    assert.equal((await link(next)).status, 200);
    const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
      format: "jwk",
    });
    const grant = (environment: TestEnvironment) =>
      service.fetch(`/v1/account/environments/${environment.id}/grant`, {
        method: "POST",
        headers: { Authorization: `Bearer ${owner.sessionToken}` },
        body: JSON.stringify({ key }),
      });
    const refused = await grant(old);
    assert.equal(refused.status, 404);
    assert.deepEqual(await refused.json(), { error: "unknown_environment" });
    // Devices pin the environment public key, and the list carries only the new one.
    assert.deepEqual(
      (await list()).map(({ id, publicKey }) => ({ id, publicKey })),
      [{ id: next.id, publicKey: next.publicKey }],
    );
    assert.notEqual(next.publicKey, old.publicKey);
  });

  test("two running computers with one host key never replace each other by themselves", async () => {
    await start();
    const first = createEnvironment();
    assert.equal((await link(first, { name: "Studio" })).status, 200);
    const socket = await connect(service, first);
    const clone = reinstalled(first);
    const { generation } = await row(first);
    assert.deepEqual(activeComputer(await link(clone)), {
      id: first.id,
      name: "Studio",
      generation,
    });
    assert.deepEqual(await ids(), [first.id]);
    assert.equal((await row(first)).online, true);

    // The user agrees on the clone.
    assert.equal((await link(clone, { replaces: generation })).status, 200);
    assert.deepEqual(await socket.closed, SUPERSEDED);
    assert.deepEqual(await ids(), [clone.id]);
    // The answer to that request was lost, and the client sends it again.
    assert.equal((await link(clone, { replaces: generation })).status, 200);
    assert.deepEqual(await ids(), [clone.id]);
  });

  test("a computer that was linked a moment ago counts as running until its daemon connects", async () => {
    await start();
    const first = createEnvironment();
    assert.equal((await link(first)).status, 200);
    const second = reinstalled(first);
    assert.equal(activeComputer(await link(second)).id, first.id);
    await run("UPDATE environment_links SET linked_at = linked_at - 60000");
    assert.equal((await link(second)).status, 200);
    assert.deepEqual(await ids(), [second.id]);
  });

  test("an outdated generation replaces nothing and returns the current link", async () => {
    await start();
    const first = createEnvironment();
    assert.equal((await link(first)).status, 200);
    const stale = (await row(first)).generation;
    assert.equal((await unlink(service, owner, first.id)).status, 204);
    assert.equal((await link(first)).status, 200);
    const socket = await connect(service, first);
    const current = (await row(first)).generation;
    assert.notEqual(current, stale);

    const clone = reinstalled(first);
    assert.equal(activeComputer(await link(clone, { replaces: stale })).generation, current);
    assert.deepEqual(await ids(), [first.id]);
    socket.send("latency 5");
    // It fails for an offline computer too: the user agreed to something else.
    socket.close();
    await expectOffline(first);
    assert.equal(activeComputer(await link(clone, { replaces: stale })).generation, current);
  });

  test("only one of several reinstalls at the same time takes the place", async () => {
    await start();
    const old = createEnvironment();
    await linkOffline(old);
    const contenders = Array.from({ length: 4 }, () => reinstalled(old));
    const results = await Promise.all(contenders.map((environment) => link(environment)));
    const winners = contenders.filter((_, index) => results[index]?.status === 200);
    assert.equal(winners.length, 1);
    assert.deepEqual(await ids(), [winners[0]?.id]);
    for (const result of results)
      if (result.status !== 200) assert.equal(activeComputer(result).id, winners[0]?.id);

    const fresh = createEnvironment();
    const first = await Promise.all([link(fresh), link(reinstalled(fresh))]);
    assert.deepEqual(
      first.map(({ status }) => status).toSorted((a, b) => a - b),
      [200, 409],
    );
    assert.equal((await ids()).length, 2);
  });

  describe("an interrupted replacement", () => {
    const steps: [string, ServiceOptions, string | undefined][] = [
      ["marking the old link", {}, triggers["marking the old link"]],
      ["closing the old connection", { relayCleanupUnavailable: true }, undefined],
      ["writing the new link", {}, triggers["writing the new link"]],
      ["publishing the new link", { relayPublicationUnavailable: true }, undefined],
    ];

    test.each(steps)("continues after %s failed", async (_step, faults, trigger) => {
      await start({ bindings: { SIGO_ENVIRONMENT_QUOTA: "1" } });
      const old = createEnvironment();
      await linkOffline(old, "Studio");
      if (trigger) await run(trigger);
      else await service.reconfigure(faults);

      const next = reinstalled(old);
      assert.deepEqual(await link(next), { status: 503, body: { error: "link_pending" } });
      assert.equal((await list()).length, 1);

      if (trigger) await run("DROP TRIGGER interrupt");
      else await service.reconfigure({});
      assert.equal((await link(next)).status, 200);
      assert.deepEqual(await ids(), [next.id]);
      (await connect(service, next)).close();
      const refused = await openSocket(service, hostDaemonPath(old), [RELAY_PROTOCOL]);
      assert.deepEqual(await refused.socket?.closed, SUPERSEDED);
    });

    test("can be finished by the old computer or by another reinstall as well", async () => {
      await start({ bindings: { SIGO_ENVIRONMENT_QUOTA: "1" } });
      const old = createEnvironment();
      await linkOffline(old);
      await run(triggers["writing the new link"]);
      assert.equal((await link(reinstalled(old))).status, 503);
      await run("DROP TRIGGER interrupt");
      assert.equal((await link(old)).status, 200);
      const socket = await connect(service, old);
      assert.deepEqual(await linkStatus(old), { linked: true });
      socket.close();
      await expectOffline(old);

      await run(triggers["writing the new link"]);
      assert.equal((await link(reinstalled(old))).status, 503);
      await run("DROP TRIGGER interrupt");
      const third = reinstalled(old);
      assert.equal((await link(third)).status, 200);
      assert.deepEqual(await ids(), [third.id]);
    });
  });

  test("a replaced daemon is told so, and only its own account learns it", async () => {
    await start();
    const old = createEnvironment();
    await linkOffline(old);
    const next = reinstalled(old);
    assert.equal((await link(next)).status, 200);

    const { socket } = await openSocket(service, hostDaemonPath(old), [RELAY_PROTOCOL]);
    assert.deepEqual(await socket?.closed, SUPERSEDED);
    assert.deepEqual(socket?.messages, []);
    // Without the registered key, the Relay knows nothing about this Environment.
    const stranger = await openSocket(service, hostDaemonPath(old, next.publicKey), [
      RELAY_PROTOCOL,
    ]);
    assert.equal(stranger.status, 404);
    assert.deepEqual(await linkStatus(old), { linked: false, superseded: true });
    const other = await createTestAccount(await service.d1());
    assert.deepEqual(await linkStatus(old, other), { linked: false });

    // It takes the place back only when asked to.
    const socketOfNext = await connect(service, next);
    const { generation } = activeComputer(await link(old));
    assert.equal((await link(old, { replaces: generation })).status, 200);
    assert.deepEqual(await socketOfNext.closed, SUPERSEDED);
    assert.deepEqual(await linkStatus(old), { linked: true });
    assert.deepEqual(await linkStatus(next), { linked: false, superseded: true });
    (await connect(service, old)).close();
  });

  test("a computer that was removed is not superseded", async () => {
    await start();
    const environment = createEnvironment();
    assert.equal((await link(environment)).status, 200);
    assert.equal((await unlink(service, owner, environment.id)).status, 204);
    assert.deepEqual(await linkStatus(environment), { linked: false });
    const refused = await openSocket(service, hostDaemonPath(environment), [RELAY_PROTOCOL]);
    assert.equal(refused.status, 404);
  });

  test("other accounts, OS users, labels, and kinds keep their own links", async () => {
    await start({ bindings: { SIGO_ENVIRONMENT_QUOTA: "9" } });
    const installed = createEnvironment();
    await linkOffline(installed, "MacBook Pro");
    const { hostKey } = installed.origin;
    const main: TestEnvironment = {
      ...createEnvironment(),
      origin: { kind: "development", hostKey, label: "main" },
    };
    const branch: TestEnvironment = {
      ...createEnvironment(),
      origin: { kind: "development", hostKey, label: "feature" },
    };
    // Another OS user, or another computer, has another host key and may report the same name.
    const otherUser = createEnvironment();
    for (const environment of [main, branch, otherUser])
      await linkOffline(environment, "MacBook Pro");
    assert.equal((await ids()).length, 4);
    const nextMain = reinstalled(main);
    assert.equal((await link(nextMain)).status, 200);
    assert.deepEqual(
      new Set(await ids()),
      new Set([installed.id, branch.id, otherUser.id, nextMain.id]),
    );

    const stranger = await createTestAccount(await service.d1());
    const sameKey = reinstalled(installed);
    assert.equal((await postLink(service, stranger, sameKey)).status, 200);
    assert.deepEqual(await ids(stranger), [sameKey.id]);
    assert.equal((await ids()).length, 4);
  });

  describe("an upgraded daemon that reports an origin in use", () => {
    async function twoLinks() {
      await start();
      const first = createEnvironment();
      const second = reinstalled(first);
      const separate = { ...second, origin: createEnvironment().origin };
      assert.equal((await link(first, { name: "One" })).status, 200);
      assert.equal((await link(separate, { name: "Two" })).status, 200);
      await forgetOrigin(second);
      return { first, second };
    }

    test("takes the place of an offline link", async () => {
      const { first, second } = await twoLinks();
      const socket = await connect(service, first);
      socket.close();
      await expectOffline(first);
      assert.equal((await reportOrigin(service, second, owner.accountId)).status, 204);
      assert.deepEqual(await ids(), [second.id]);
      assert.deepEqual((await row(second)).origin, second.origin);
      assert.deepEqual(await linkStatus(first), { linked: false, superseded: true });
    });

    test("stays beside a running link until the user keeps either of them", async () => {
      const { first, second } = await twoLinks();
      const sockets = [await connect(service, first), await connect(service, second)];
      const report = () => reportOrigin(service, second, owner.accountId);
      assert.equal((await report()).status, 204);
      assert.equal((await report()).status, 204);
      assert.deepEqual(
        (await list()).map(({ id, duplicateOf, online }) => ({ id, duplicateOf, online })),
        [
          { id: first.id, duplicateOf: undefined, online: true },
          { id: second.id, duplicateOf: first.id, online: true },
        ],
      );
      // Signing in again on either one changes nothing without an answer.
      assert.equal((await link(second)).status, 200);
      assert.equal((await link(first)).status, 200);
      assert.equal((await row(second)).duplicateOf, first.id);

      // "Keep this one" on the computer that has the place.
      const { generation } = await row(second);
      assert.equal((await link(first, { replaces: randomUUID() })).status, 409);
      assert.equal((await link(first, { replaces: generation })).status, 200);
      assert.deepEqual(await ids(), [first.id]);
      assert.deepEqual(await sockets[1]?.closed, SUPERSEDED);
      sockets[0]?.close();
    });

    test("gets the place when the user keeps it, or removes the other one", async () => {
      const { first, second } = await twoLinks();
      const socket = await connect(service, first);
      const own = await connect(service, second);
      assert.equal((await reportOrigin(service, second, owner.accountId)).status, 204);
      const { generation } = await row(first);
      assert.equal((await link(second, { name: "Two", replaces: generation })).status, 200);
      assert.deepEqual(await socket.closed, SUPERSEDED);
      const kept = await row(second);
      assert.deepEqual([kept.name, kept.duplicateOf, kept.online], ["Two", undefined, true]);

      const third = { ...reinstalled(second), origin: createEnvironment().origin };
      assert.equal((await link(third)).status, 200);
      assert.equal(
        (await reportOrigin(service, third, owner.accountId, second.origin)).status,
        204,
      );
      assert.equal((await row(third)).duplicateOf, second.id);
      assert.equal((await unlink(service, owner, second.id)).status, 204);
      assert.equal((await row(third)).duplicateOf, undefined);
      own.close();
      // It has the place now, so a reinstall asks about it.
      const socketOfThird = await connect(service, third);
      assert.equal(activeComputer(await link(reinstalled(second))).id, third.id);
      socketOfThird.close();
    });

    test.each([
      ["the first one", "closing the old connection"],
      ["the first one", "writing the new link"],
      ["the second one", "closing the old connection"],
      ["the second one", "writing the new link"],
    ] as const)(
      "still asks after keeping %s failed at %s, and the same answer finishes it",
      async (kept, step) => {
        const { first, second } = await twoLinks();
        const sockets = [await connect(service, first), await connect(service, second)];
        assert.equal((await reportOrigin(service, second, owner.accountId)).status, 204);
        const [stays, leaves] = kept === "the first one" ? [first, second] : [second, first];
        const keep = { replaces: (await row(leaves)).generation };
        if (step === "writing the new link") await run(triggers[step]);
        else await service.reconfigure({ relayCleanupUnavailable: true });

        assert.deepEqual(await link(stays, keep), {
          status: 503,
          body: { error: "link_pending" },
        });
        // Both rows still use a slot, so the list keeps the question and the generation that answers it.
        assert.deepEqual(
          (await list()).map(({ id, duplicateOf }) => ({ id, duplicateOf })),
          [
            { id: first.id, duplicateOf: undefined },
            { id: second.id, duplicateOf: first.id },
          ],
        );
        assert.equal((await row(leaves)).generation, keep.replaces);

        if (step === "writing the new link") await run("DROP TRIGGER interrupt");
        else await service.reconfigure({});
        assert.equal((await link(stays, keep)).status, 200);
        assert.deepEqual(await ids(), [stays.id]);
        assert.equal((await row(stays)).duplicateOf, undefined);
        for (const socket of sockets) socket.close();
      },
    );

    test("takes the name that the user gave the link it replaces, unless it has its own", async () => {
      const { first, second } = await twoLinks();
      await rename(first, "Studio");
      (await connect(service, first)).close();
      await expectOffline(first);
      assert.equal((await reportOrigin(service, second, owner.accountId)).status, 204);
      assert.deepEqual(await ids(), [second.id]);
      assert.equal(await shown(second), "Studio");
      // It is the user's name from now on, whatever the daemon reports.
      assert.equal((await link(second, { name: "Two" })).status, 200);
      assert.equal(await shown(second), "Studio");

      const third = { ...reinstalled(second), origin: createEnvironment().origin };
      assert.equal((await link(third, { name: "Three" })).status, 200);
      await rename(third, "Desk");
      await expectOffline(second);
      await run("UPDATE environment_links SET linked_at = linked_at - 60000");
      assert.equal(
        (await reportOrigin(service, third, owner.accountId, second.origin)).status,
        204,
      );
      assert.deepEqual(await ids(), [third.id]);
      assert.equal(await shown(third), "Desk");
    });

    test("takes the user's name of a running link that the user replaces with it", async () => {
      const { first, second } = await twoLinks();
      const sockets = [await connect(service, first), await connect(service, second)];
      await rename(first, "Studio");
      assert.equal((await reportOrigin(service, second, owner.accountId)).status, 204);
      const { generation } = await row(first);
      assert.equal((await link(second, { name: "Two", replaces: generation })).status, 200);
      assert.deepEqual(await ids(), [second.id]);
      assert.equal(await shown(second), "Studio");
      for (const socket of sockets) socket.close();
    });

    test("continues after an interruption", async () => {
      const { first, second } = await twoLinks();
      (await connect(service, first)).close();
      await expectOffline(first);
      await service.reconfigure({ relayCleanupUnavailable: true });
      const interrupted = await reportOrigin(service, second, owner.accountId);
      assert.equal(interrupted.status, 503);
      await service.reconfigure({});
      assert.equal((await reportOrigin(service, second, owner.accountId)).status, 204);
      assert.deepEqual(await ids(), [second.id]);
    });
  });
});

test("the unique origin migration keeps duplicates that exist and marks the later ones", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response(null); } };",
    d1Databases: { DB: randomUUID() },
  });
  try {
    const d1 = await mf.getD1Database("DB");
    const files = migrationFiles();
    const index = files.indexOf("0032_environment_link_unique_origin.sql");
    assert.ok(index > 0);
    await applyMigrations(d1, files.slice(0, index));
    const insert = (id: string, linkedAt: number, kind: string, label: string | null) =>
      d1
        .prepare(
          "INSERT INTO environment_links (environment_id, account_id, public_key, linked_at, origin_kind, host_key, origin_label) VALUES (?, 'a', 'k', ?, ?, 'h', ?)",
        )
        .bind(id, linkedAt, kind, label)
        .run();
    await insert("late", 3, "installed", null);
    await insert("early", 1, "installed", null);
    await insert("tie", 1, "installed", null);
    await insert("main", 1, "development", "main");
    await insert("main-again", 2, "development", "main");
    await insert("feature", 2, "development", "feature");
    await applyMigrations(d1, files.slice(index));
    const { results } = await d1
      .prepare(
        "SELECT environment_id AS id FROM environment_links WHERE origin_conflict ORDER BY 1",
      )
      .all();
    assert.deepEqual(
      results.map(({ id }) => id),
      ["late", "main-again", "tie"],
    );
  } finally {
    await mf.dispose();
  }
});
