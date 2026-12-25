import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { accountEnvironmentsSchema, type ReportedEnvironmentOrigin } from "@sigo/relay/contract";
import { listAccountEnvironments } from "@sigo/relay/server";
import { Miniflare } from "miniflare";
import { afterEach, describe, test } from "vitest";

import { openDatabase } from "../src/database.ts";
import { createTestAccount, type TestAccount } from "./accounts.ts";
import { setCloudPlan } from "./cloud-environment-helpers.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";
import {
  createEnvironment,
  link,
  prove,
  reportOrigin,
  signAs,
  unlink,
  type TestEnvironment,
} from "./environments.ts";
import { startService, TEST_CLOUD_ADMIN_SECRET, type TestService } from "./service.ts";

const PATH = "/v1/account/environments";
const HOST_KEY = "wl9d1V_8LKvhMI7aeEM3gqSUk3SIvrzL5SLIvhaRJfo";
const development: ReportedEnvironmentOrigin = {
  kind: "development",
  hostKey: HOST_KEY,
  label: "feat-sigo-1293",
};

describe("the origin of an EnvironmentLink", () => {
  let service: TestService;
  afterEach(() => service.dispose());

  async function start(bindings: Record<string, string> = {}) {
    service = await startService({ bindings });
    return createTestAccount(await service.d1());
  }

  async function originOf(account: TestAccount, environmentId: string) {
    const response = await service.fetch(PATH, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    const { environments } = accountEnvironmentsSchema.parse(await response.json());
    return environments.find(({ id }) => id === environmentId)?.origin;
  }

  async function updateByOf(account: TestAccount, environmentId: string) {
    const response = await service.fetch(PATH, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    const { environments } = accountEnvironmentsSchema.parse(await response.json());
    return environments.find(({ id }) => id === environmentId)?.updateBy;
  }

  /** Put the row back into the state that a link from before origins has. */
  async function forgetOrigin(environment: TestEnvironment) {
    await (
      await service.d1()
    )
      .prepare(
        "UPDATE environment_links SET origin_kind = NULL, host_key = NULL, origin_label = NULL WHERE environment_id = ?",
      )
      .bind(environment.id)
      .run();
  }

  async function register(
    account: TestAccount,
    environment: TestEnvironment,
    body: { proof: string; origin?: unknown },
  ) {
    const response = await service.fetch(PATH, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        environmentId: environment.id,
        publicKey: environment.publicKey,
        name: "Studio",
        ...body,
      }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  }

  test("a computer without an origin says by when it must be updated, until it reports one", async () => {
    const account = await start({ SIGO_COMPUTER_UPDATE_BY: "2027-01-24" });
    const old = createEnvironment();
    const current = createEnvironment();
    await link(service, account, old);
    await link(service, account, current);
    await forgetOrigin(old);

    assert.equal(await updateByOf(account, old.id), "2027-01-24");
    assert.equal(await updateByOf(account, current.id), undefined);

    await reportOrigin(service, old, account.accountId, development);
    assert.equal(await updateByOf(account, old.id), undefined);
  });

  test("no computer has a date while the Service has none, or one that is not a date", async () => {
    for (const bindings of [{}, { SIGO_COMPUTER_UPDATE_BY: "soon" }]) {
      const account = await start(bindings);
      const old = createEnvironment();
      await link(service, account, old);
      await forgetOrigin(old);
      assert.equal(await updateByOf(account, old.id), undefined);
      if (!("SIGO_COMPUTER_UPDATE_BY" in bindings)) await service.dispose();
    }
  });

  test("is stored with the link, updated by linking again, and listed for the account", async () => {
    const owner = await start();
    const installed = createEnvironment();
    const dev = { ...createEnvironment(), origin: development };
    assert.equal((await link(service, owner, installed)).status, 200);
    assert.equal((await link(service, owner, dev)).status, 200);
    assert.deepEqual(await originOf(owner, installed.id), installed.origin);
    assert.deepEqual(await originOf(owner, dev.id), development);

    const moved: TestEnvironment = { ...dev, origin: { kind: "installed", hostKey: HOST_KEY } };
    assert.equal((await link(service, owner, moved)).status, 200);
    assert.deepEqual(await originOf(owner, dev.id), moved.origin);
  });

  test("cannot be changed after signing", async () => {
    const owner = await start();
    const environment: TestEnvironment = { ...createEnvironment(), origin: development };
    const proof = prove(environment, owner.accountId, undefined, service.origin.origin);
    for (const origin of [
      { ...development, label: "main" },
      { ...development, hostKey: "x".repeat(43) },
      { kind: "installed", hostKey: HOST_KEY },
    ])
      assert.deepEqual(await register(owner, environment, { proof, origin }), {
        status: 400,
        body: { error: "invalid_proof" },
      });
    assert.equal((await register(owner, environment, { proof, origin: development })).status, 200);
  });

  test("is required: a v1 proof is refused with and without an origin", async () => {
    const owner = await start();
    const environment = createEnvironment();
    const proof = signAs(
      environment,
      `Sigo environment link v1\0${service.origin.origin}\0${owner.accountId}\0${environment.id}`,
    );
    assert.deepEqual(await register(owner, environment, { proof }), {
      status: 400,
      body: { error: "invalid_request" },
    });
    assert.deepEqual(await register(owner, environment, { proof, origin: environment.origin }), {
      status: 400,
      body: { error: "invalid_proof" },
    });
    assert.equal(await originOf(owner, environment.id), undefined);
  });

  test("can never be cloud when a daemon states it", async () => {
    const owner = await start();
    const environment = createEnvironment();
    const proof = signAs(
      environment,
      `Sigo environment link v2\0${service.origin.origin}\0${owner.accountId}\0${environment.id}\0cloud`,
    );
    assert.deepEqual(await register(owner, environment, { proof, origin: { kind: "cloud" } }), {
      status: 400,
      body: { error: "invalid_request" },
    });

    assert.equal((await link(service, owner, environment)).status, 200);
    const report = await reportOrigin(service, environment, owner.accountId, { kind: "cloud" });
    assert.equal(report.status, 400);
    assert.deepEqual(await originOf(owner, environment.id), environment.origin);
  });

  test("is cloud for an Environment that the Service runs, whatever its daemon reports", async () => {
    const owner = await start({
      SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET,
      SIGO_COMPUTER_UPDATE_BY: "2027-01-24",
    });
    assert.equal((await setCloudPlan(service, owner.sessionToken, { plan: "pro" })).status, 200);
    const provision = (environment: TestEnvironment) =>
      service.fetch("/v1/cloud/environments", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ environmentId: environment.id, name: "Cloud computer" }),
      });

    const linkedFirst = createEnvironment();
    assert.equal((await link(service, owner, linkedFirst)).status, 200);
    assert.equal((await provision(linkedFirst)).status, 201);
    assert.deepEqual(await originOf(owner, linkedFirst.id), { kind: "cloud" });
    assert.equal((await reportOrigin(service, linkedFirst, owner.accountId)).status, 204);
    assert.deepEqual(await originOf(owner, linkedFirst.id), { kind: "cloud" });

    const provisionedFirst = createEnvironment();
    assert.equal((await provision(provisionedFirst)).status, 201);
    assert.equal((await link(service, owner, provisionedFirst)).status, 200);
    assert.deepEqual(await originOf(owner, provisionedFirst.id), { kind: "cloud" });

    // Its daemon has not reported an origin since the Service began to ask for one.
    await forgetOrigin(linkedFirst);
    assert.deepEqual(await originOf(owner, linkedFirst.id), { kind: "cloud" });

    // Its user cannot update it, so one from before origins has no day either.
    await forgetOrigin(provisionedFirst);
    assert.equal(await updateByOf(owner, provisionedFirst.id), undefined);
  });

  test("is reported by a linked daemon with its environment key alone", async () => {
    const owner = await start();
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    await forgetOrigin(environment);
    assert.equal(await originOf(owner, environment.id), undefined);

    const report = await reportOrigin(service, environment, owner.accountId, development);
    assert.equal(report.status, 204);
    assert.deepEqual(await originOf(owner, environment.id), development);
  });

  test("a report is refused without the key, for another account, and after unlinking", async () => {
    const owner = await start();
    const other = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    const report = (accountId: string, signer?: TestEnvironment) =>
      reportOrigin(service, environment, accountId, development, signer);
    assert.equal((await report(owner.accountId)).status, 404);

    assert.equal((await link(service, owner, environment)).status, 200);
    assert.equal((await report(owner.accountId, createEnvironment())).status, 401);
    const unsigned = await service.fetch(`${PATH}/${environment.id}/origin`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
      body: JSON.stringify({ accountId: owner.accountId, origin: development }),
    });
    assert.equal(unsigned.status, 401);
    assert.equal((await report(other.accountId)).status, 404);
    assert.deepEqual(await originOf(owner, environment.id), environment.origin);

    assert.equal((await unlink(service, owner, environment.id)).status, 204);
    assert.equal((await report(owner.accountId)).status, 404);
  });
});

test("the origin migration keeps the links that exist", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response(null); } };",
    d1Databases: { DB: randomUUID() },
  });
  try {
    const d1 = await mf.getD1Database("DB");
    const files = migrationFiles();
    const index = files.indexOf("0030_environment_link_origin.sql");
    assert.ok(index > 0);
    await applyMigrations(d1, files.slice(0, index));
    const environment = createEnvironment();
    await d1
      .prepare(
        "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at, generation) VALUES (?, 'a', ?, 'Studio', 1000, ?)",
      )
      .bind(environment.id, environment.publicKey, "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10")
      .run();
    await applyMigrations(d1, files.slice(index));
    assert.deepEqual(await listAccountEnvironments(openDatabase(d1), "a"), [
      {
        environmentId: environment.id,
        name: "Studio",
        publicKey: environment.publicKey,
        linkedAt: new Date(1000),
        channelKeyCertificate: null,
        generation: "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10",
        unlinking: false,
        origin: undefined,
        originConflict: false,
      },
    ]);
  } finally {
    await mf.dispose();
  }
});
