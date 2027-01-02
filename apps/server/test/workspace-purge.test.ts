import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { queueLateWorkspacePurge } from "@sigo/workspaces/server";
import { afterEach, describe, test } from "vitest";
import { z } from "zod";

import { openDatabase } from "../src/database.ts";
import { createTestAccount, type TestAccount } from "./accounts.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Purging Workspaces for good (ADR-0045) through the built API Worker on miniflare D1: the cron sweep removes Workspaces deleted
// more than 7 days ago, and deleting an Account removes the Workspaces it owns plus its memberships elsewhere.
// There are no fake timers: tests backdate `deleted_at` in D1 and then fire the scheduled handler.

const WEB = "https://web.test";
const DAY = 24 * 60 * 60 * 1000;

function headers(token: string): Record<string, string> {
  return { Origin: WEB, "Content-Type": "application/json", Authorization: `Bearer ${token}` };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return { ...value };
}

async function create(svc: TestService, account: TestAccount, key: string) {
  const response = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(account.sessionToken),
    body: JSON.stringify({
      name: `Workspace ${key}`,
      key,
      address: "workspace-" + crypto.randomUUID(),
      color: "tile-1",
    }),
  });
  assert.equal(response.status, 201, key);
  return json(response);
}

async function rekey(
  svc: TestService,
  account: TestAccount,
  workspace: Record<string, unknown>,
  key: string,
) {
  const response = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
    method: "PUT",
    headers: headers(account.sessionToken),
    body: JSON.stringify({
      name: workspace.name,
      key,
      color: workspace.color,
      version: workspace.version,
    }),
  });
  assert.equal(response.status, 200);
  return json(response);
}

async function remove(svc: TestService, account: TestAccount, workspace: Record<string, unknown>) {
  const response = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
    method: "DELETE",
    headers: headers(account.sessionToken),
    body: JSON.stringify({ version: workspace.version }),
  });
  assert.equal(response.status, 200);
}

function restore(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/workspaces/${String(id)}/restore`, {
    method: "POST",
    headers: headers(account.sessionToken),
  });
}

async function addMember(svc: TestService, workspaceId: unknown, account: TestAccount) {
  await addWorkspaceMember(await svc.d1(), workspaceId, account);
}

async function backdate(svc: TestService, workspaceId: unknown, ago: number) {
  const d1 = await svc.d1();
  await certifyGrantChange(d1, workspaceId, () =>
    d1
      .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now() - ago, workspaceId)
      .run(),
  );
}

async function scheduled(svc: TestService) {
  const worker = await svc.miniflare.getWorker();
  return worker.scheduled({ cron: "*/5 * * * *" });
}

/** Workspace ids that still have any row in `workspaces`, `workspace_memberships`, `workspace_key_aliases`, or `workspace_member_events`. */
async function storedWorkspaceIds(svc: TestService): Promise<string[]> {
  const { results } = await (
    await svc.d1()
  )
    .prepare(
      `SELECT id FROM workspaces UNION SELECT workspace_id FROM workspace_memberships UNION SELECT workspace_id FROM workspace_key_aliases UNION SELECT workspace_id FROM workspace_member_events`,
    )
    .all<{ id: string }>();
  return results.map(({ id }) => id).sort();
}

async function memberships(svc: TestService, accountId: string): Promise<string[]> {
  const { results } = await (
    await svc.d1()
  )
    .prepare(
      "SELECT workspace_id FROM workspace_memberships WHERE account_id = ? ORDER BY workspace_id",
    )
    .bind(accountId)
    .all<{ workspace_id: string }>();
  return results.map(({ workspace_id }) => workspace_id);
}

describe("Workspace purge: cron sweep and Account deletion", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("a failed deletion batch retains the same cleanup intent for the next sweep", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const expired = await create(svc, owner, "PAY");
    await remove(svc, owner, expired);
    await backdate(svc, expired.id, 8 * DAY);
    await d1
      .prepare(
        "CREATE TRIGGER reject_purge BEFORE DELETE ON workspaces BEGIN SELECT RAISE(ABORT, 'planned failure'); END",
      )
      .run();
    assert.equal((await scheduled(svc)).outcome, "exception");
    assert.deepEqual(await memberships(svc, owner.accountId), [expired.id]);
    await d1.prepare("DROP TRIGGER reject_purge").run();
    assert.equal((await scheduled(svc)).outcome, "ok");
    assert.deepEqual(await storedWorkspaceIds(svc), []);
  });

  test("a storage outage leaves a retryable purge after D1 removal and cold restart", async () => {
    const persistRoot = await mkdtemp(join(tmpdir(), "sigo-purge-"));
    try {
      const svc = await startService({ persistRoot });
      service = svc;
      const owner = await createTestAccount(await svc.d1());
      const expired = await create(svc, owner, "PAY");
      const id = String(expired.id);
      const file = `workspaces/${id}/attachments/file`;
      const copy = `workspace-copies/${id}/entry/body.html`;
      await (await svc.r2()).put(file, "attachment");
      await (await svc.miniflare.getR2Bucket("EXPLAINER_CONTENT", "sigo-server")).put(copy, "copy");
      await remove(svc, owner, expired);
      await backdate(svc, id, 8 * DAY);
      await svc.reconfigure({ cloudStorageUnavailable: true });
      assert.equal((await scheduled(svc)).outcome, "exception");
      assert.deepEqual(await storedWorkspaceIds(svc), []);
      await svc.reconfigure({});
      assert.ok(await (await svc.r2()).head(file));
      assert.equal((await scheduled(svc)).outcome, "ok");
      assert.equal(await (await svc.r2()).head(file), null);
      assert.equal(
        await (await svc.miniflare.getR2Bucket("EXPLAINER_CONTENT", "sigo-server")).head(copy),
        null,
      );
      assert.equal((await restore(svc, owner, id)).status, 404);

      // A previously admitted upload completes after the store has been erased.
      await (await svc.r2()).put(file, "late upload");
      assert.equal(await queueLateWorkspacePurge(openDatabase(await svc.d1()), id), true);
      assert.equal((await scheduled(svc)).outcome, "ok");
      assert.equal(await (await svc.r2()).head(file), null);
    } finally {
      await service?.dispose();
      service = undefined;
      await rm(persistRoot, { recursive: true, force: true });
    }
  });

  test("the sweep purges Workspaces deleted over 7 days ago with memberships and aliases, and releases their keys", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const expired = await rekey(svc, owner, await create(svc, owner, "PAY"), "PMT");
    const recent = await create(svc, owner, "PLT");
    const live = await create(svc, owner, "OPS");
    await addMember(svc, expired.id, member);
    await addMember(svc, recent.id, member);
    await remove(svc, owner, expired);
    await remove(svc, owner, recent);
    await backdate(svc, expired.id, 7 * DAY + 60_000);
    await backdate(svc, recent.id, 7 * DAY - 60_000);

    await scheduled(svc);

    assert.deepEqual(await storedWorkspaceIds(svc), [String(recent.id), String(live.id)].sort());
    const purged = await restore(svc, owner, expired.id);
    assert.equal(purged.status, 404);
    assert.equal((await json(purged)).code, "NOT_FOUND");
    assert.equal((await restore(svc, owner, recent.id)).status, 200);
    for (const key of ["PMT", "PAY"]) await create(svc, owner, key);

    // A second sweep with nothing expired changes nothing.
    await scheduled(svc);
    assert.equal((await storedWorkspaceIds(svc)).length, 4);
  });

  test("a failing Live Activity sweep neither stops the purge nor hides the failure", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const expired = await create(svc, owner, "PAY");
    await remove(svc, owner, expired);
    await backdate(svc, expired.id, 7 * DAY + 60_000);
    // The Live Activity sweep starts by pruning this table, so without it that sweep throws at once.
    await d1.prepare("DROP TABLE live_activity_reports").run();

    const result = await scheduled(svc);

    assert.equal(result.outcome, "exception");
    assert.deepEqual(await storedWorkspaceIds(svc), []);
  });

  test("deleting an Account purges solo and already-deleted owned Workspaces and removes memberships elsewhere", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const leaving = await createTestAccount(d1, { email: "leaving@example.com" });
    const other = await createTestAccount(d1, { email: "other@example.com" });
    const solo = await rekey(svc, leaving, await create(svc, leaving, "PAY"), "PMT");
    const deleted = await create(svc, leaving, "OLD");
    await remove(svc, leaving, deleted);
    const shared = await create(svc, other, "PAY");
    await addMember(svc, shared.id, leaving);

    const response = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(leaving.sessionToken),
      body: "{}",
    });
    assert.equal(response.status, 200);
    assert.ok(solo.id);

    assert.deepEqual(await storedWorkspaceIds(svc), [String(shared.id)]);
    assert.deepEqual(await memberships(svc, leaving.accountId), []);
    assert.deepEqual(await memberships(svc, other.accountId), [String(shared.id)]);
    const kept = await svc.fetch(`/v1/workspaces/${String(shared.id)}`, {
      headers: headers(other.sessionToken),
    });
    assert.equal(kept.status, 200);
    assert.equal((await json(kept)).memberCount, 1);
  });

  test("retains the newest Workspace Explainer before purging its Account and public link", async () => {
    service = await startService({
      bindings: {
        SIGO_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
      },
    });
    const svc = service;
    const d1 = await svc.d1();
    const [owner, author, successor] = await Promise.all([
      createTestAccount(d1),
      createTestAccount(d1, { name: "Ana" }),
      createTestAccount(d1),
    ]);
    const { id: workspaceId } = z.object({ id: z.uuid() }).parse(await create(svc, owner, "PAY"));
    await addMember(svc, workspaceId, author);
    await addMember(svc, workspaceId, successor);
    const req = (account: TestAccount, path = "", input?: unknown) =>
      svc.fetch(`/v1/explainers${path}`, {
        headers: headers(account.sessionToken),
        ...(input === undefined ? {} : { method: "POST", body: JSON.stringify(input) }),
      });
    const first = {
      title: "Older page",
      html: "<h1>Older page</h1>",
      sourceNote: "Private context",
    };
    const { id } = z.object({ id: z.uuid() }).parse(await (await req(author, "", first)).json());
    const publicPath = `/${id}/public-link`;
    const review = await req(author, publicPath, { action: "review", author: false });
    const approval = z.object({ token: z.uuid(), version: z.number() }).parse(await review.json());
    const published = await req(author, publicPath, { action: "approve", ...approval });
    const { slug } = z.object({ slug: z.uuid() }).parse(await published.json());
    const publicWorker = await svc.miniflare.getWorker("sigo-explainer-public");
    const publicPage = () => publicWorker.fetch(`https://pages.sigo.sh/e/${slug}`);
    assert.equal((await publicPage()).status, 200);
    const share = await req(author, `/${id}/share`, { workspaceId });
    const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
    const path = `/shared/${workspaceId}/${entryId}`;
    const html = "<h1>Surviving page</h1>";
    assert.equal(
      (await req(author, "", { ...first, id, title: "Surviving page", html })).status,
      201,
    );

    const deleted = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(author.sessionToken),
      body: "{}",
    });
    assert.equal(deleted.status, 200, await deleted.text());
    assert.equal((await publicPage()).status, 404);
    const content = await svc.miniflare.getR2Bucket("EXPLAINER_CONTENT", "sigo-server");
    assert.equal((await content.list({ prefix: `${author.accountId}/` })).objects.length, 0);
    assert.equal(
      (await content.list({ prefix: `workspace-copies/${workspaceId}/` })).objects.length,
      1,
    );
    const copy = await req(successor, path);
    assert.equal(copy.status, 200);
    const body = await json(copy);
    assert.equal(body.html, html);
    assert.equal(body.version, 2);
    assert.equal(body.authorName, "Ana");
    assert.equal(body.formerMember, true);
    assert.equal(body.sourceNote, undefined);
    assert.equal(body.publicLink, undefined);
    assert.equal((await req(successor, `${path}?version=1`)).status, 404);
    assert.equal((await json(await req(owner))).bytes, Buffer.byteLength(html));
    assert.equal((await json(await req(successor))).bytes, 0);

    const transfer = await svc.fetch(`/v1/workspaces/${workspaceId}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: successor.accountId }),
    });
    assert.equal(transfer.status, 201);
    const { id: transferId } = await json(transfer);
    const accepted = await svc.fetch(`/v1/workspaces/${workspaceId}/transfer/accept`, {
      method: "POST",
      headers: headers(successor.sessionToken),
      body: JSON.stringify({ transferId }),
    });
    assert.equal(accepted.status, 200);
    assert.equal((await json(await req(owner))).bytes, 0);
    assert.equal((await json(await req(successor))).bytes, Buffer.byteLength(html));
    assert.equal((await json(await req(successor, path))).html, html);
  });

  test("deleting an Owner Account with multi-member Workspaces is rejected with blocking Workspaces until each is transferred or deleted", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const sam = await createTestAccount(d1, { name: "Sam", email: "sam@example.com" });

    // Owned live Workspaces with other members (Member and Guest) must be resolved before deletion.
    const toTransfer = await create(svc, owner, "PAY");
    await addMember(svc, toTransfer.id, mei);
    const toDelete = await create(svc, owner, "OPS");
    await addWorkspaceMember(d1, toDelete.id, sam, { role: "guest" });

    // Solo live Workspace, already-deleted multi-member Workspace, and Workspaces owned by others do not block deletion.
    const solo = await create(svc, owner, "SOLO");
    const alreadyDeleted = await create(svc, owner, "OLD");
    await addMember(svc, alreadyDeleted.id, mei);
    await remove(svc, owner, alreadyDeleted);
    const meiOwned = await create(svc, mei, "MEI");
    await addMember(svc, meiOwned.id, owner);

    // 1. Direct deletion is rejected with 409 and lists only live multi-member Workspaces owned by the account.
    const blocked = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: "{}",
    });
    assert.equal(blocked.status, 409);
    const blockedBody = await json(blocked);
    assert.equal(blockedBody.code, "OWNED_WORKSPACES_REQUIRE_ACTION");
    assert.deepEqual(blockedBody.workspaces, [
      {
        id: toTransfer.id,
        name: toTransfer.name,
        key: "PAY",
        color: "tile-1",
        version: 1,
        memberCount: 2,
        pendingTransfer: null,
      },
      {
        id: toDelete.id,
        name: toDelete.name,
        key: "OPS",
        color: "tile-1",
        version: 1,
        memberCount: 2,
        pendingTransfer: null,
      },
    ]);

    // Account is not marked deleting while blocked, so the Owner can still initiate transfers or delete Workspaces.
    const deletingRow = await d1
      .prepare("SELECT deleting FROM accounts WHERE id = ?")
      .bind(owner.accountId)
      .first<{ deleting: number }>();
    assert.equal(deletingRow?.deleting, 0);

    // 2. Initiating a transfer still blocks deletion until the recipient accepts, and reports pendingTransfer details.
    const transferRes = await svc.fetch(`/v1/workspaces/${String(toTransfer.id)}/transfer`, {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ toAccountId: mei.accountId }),
    });
    assert.equal(transferRes.status, 201);
    const transfer = await json(transferRes);

    const stillBlocked = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: "{}",
    });
    assert.equal(stillBlocked.status, 409);
    const stillBlockedBody = await json(stillBlocked);
    assert.equal(stillBlockedBody.code, "OWNED_WORKSPACES_REQUIRE_ACTION");
    assert.deepEqual(stillBlockedBody.workspaces, [
      {
        id: toTransfer.id,
        name: toTransfer.name,
        key: "PAY",
        color: "tile-1",
        version: 1,
        memberCount: 2,
        pendingTransfer: {
          id: transfer.id,
          toAccountId: mei.accountId,
          toName: "Mei",
          createdAt: transfer.createdAt,
        },
      },
      {
        id: toDelete.id,
        name: toDelete.name,
        key: "OPS",
        color: "tile-1",
        version: 1,
        memberCount: 2,
        pendingTransfer: null,
      },
    ]);

    // 3. Once Mei accepts the transfer, only the remaining multi-member Workspace still blocks deletion.
    const acceptRes = await svc.fetch(`/v1/workspaces/${String(toTransfer.id)}/transfer/accept`, {
      method: "POST",
      headers: headers(mei.sessionToken),
      body: JSON.stringify({ transferId: transfer.id }),
    });
    assert.equal(acceptRes.status, 200);

    const oneLeft = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: "{}",
    });
    assert.equal(oneLeft.status, 409);
    const oneLeftBody = await json(oneLeft);
    assert.equal(oneLeftBody.code, "OWNED_WORKSPACES_REQUIRE_ACTION");
    assert.deepEqual(
      (oneLeftBody.workspaces as { id: string }[]).map(({ id }) => id),
      [String(toDelete.id)],
    );

    // 4. Soft-deleting the remaining Workspace hides it from its Guest immediately and unblocks account deletion.
    await remove(svc, owner, toDelete);
    const samView = await svc.fetch(`/v1/workspaces/${String(toDelete.id)}`, {
      headers: headers(sam.sessionToken),
    });
    assert.equal(samView.status, 404);

    const deletedAccount = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: "{}",
    });
    assert.equal(deletedAccount.status, 200);
    assert.ok(solo.id);

    // Transferred Workspace and Mei's own Workspace survive under Mei; solo and deleted Workspaces are purged.
    assert.deepEqual(
      await storedWorkspaceIds(svc),
      [String(toTransfer.id), String(meiOwned.id)].sort(),
    );
    assert.deepEqual(await memberships(svc, owner.accountId), []);
    assert.deepEqual(
      await memberships(svc, mei.accountId),
      [String(toTransfer.id), String(meiOwned.id)].sort(),
    );
    const transferredAfter = await svc.fetch(`/v1/workspaces/${String(toTransfer.id)}`, {
      headers: headers(mei.sessionToken),
    });
    assert.equal(transferredAfter.status, 200);
    const transferredWorkspace = await json(transferredAfter);
    assert.equal(transferredWorkspace.role, "owner");
    assert.equal(transferredWorkspace.memberCount, 1);
  });
});
