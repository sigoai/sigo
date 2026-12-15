import { searchWorkspaceTasks } from "@sigo/tasks/client";
import { TASK_SEARCH_RESULT_LIMIT, TASKS_SEARCH_PATH } from "@sigo/tasks/contract";
import { afterEach, describe, expect, it } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import {
  accountFetch,
  createWorkspaceViaApi,
  joinMemberViaInviteLink,
  withTasks,
} from "./workspace-tasks-helpers.ts";

let activeService: TestService | undefined;

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
});

describe("Account-wide Task search for the Command palette (SIGO-742)", () => {
  it("searches identifier and title in every Workspace the Account belongs to, and nothing else", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const eve = await createTestAccount(d1, { name: "Eve", email: "eve@example.com" });

    const payments = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Payments",
      key: "PAY",
    });
    const ops = await createWorkspaceViaApi(service, mei.sessionToken, { name: "Ops", key: "OPS" });
    const secret = await createWorkspaceViaApi(service, eve.sessionToken, {
      name: "Secret",
      key: "SEC",
    });
    await joinMemberViaInviteLink(service, mei.sessionToken, leen.sessionToken, payments.id);
    const [checkout] = await withTasks(service, mei.sessionToken, payments.id, [
      "Checkout redesign",
    ]);
    await withTasks(service, mei.sessionToken, payments.id, [
      { title: "Refund flow", parentTaskId: checkout?.id },
    ]);
    const [alerts] = await withTasks(service, mei.sessionToken, ops.id, ["Checkout alerts"]);
    await withTasks(service, eve.sessionToken, secret.id, ["Checkout secret plan"]);

    const meiSearch = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, mei.sessionToken),
      query: "checkout",
    });
    expect(meiSearch.incomplete).toBe(false);
    expect(meiSearch.hits.map(({ taskId }) => taskId)).toHaveLength(2);
    expect(meiSearch.hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workspaceId: payments.id, taskId: checkout?.id }),
        expect.objectContaining({ workspaceId: ops.id, taskId: alerts?.id }),
      ]),
    );
    expect(meiSearch.hits.find(({ taskId }) => taskId === checkout?.id)).toEqual({
      workspaceId: payments.id,
      taskId: checkout?.id,
      number: 1,
      identifier: "PAY-1",
      title: "Checkout redesign",
    });

    // Leen opened no Workspace on this device, yet finds Payments Tasks; Ops and Secret are not hers.
    const leenSearch = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "checkout",
    });
    expect(leenSearch.hits.map(({ identifier }) => identifier)).toEqual(["PAY-1"]);

    // The identifier is searchable, and one digit is enough to start a Task number search.
    const byIdentifier = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "pay-2",
    });
    expect(byIdentifier.hits[0]).toMatchObject({
      title: "Refund flow",
      parent: { title: "Checkout redesign", identifier: "PAY-1" },
    });
    const byNumber = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "2",
    });
    expect(byNumber.hits.map(({ identifier }) => identifier)).toContain("PAY-2");

    // A single letter is no search; without a session the request is refused.
    const short = await service.fetch(`${TASKS_SEARCH_PATH}?q=c`, {
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: "invalid_request" });
    const missing = await service.fetch(TASKS_SEARCH_PATH, {
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "invalid_request" });
    // Preferred Workspace ids are an ordering hint, still validated: no empty or oversized ids, at most five.
    for (const prefer of [",", "a".repeat(65), "w1,w2,w3,w4,w5,w6"]) {
      const invalid = await service.fetch(
        `${TASKS_SEARCH_PATH}?q=checkout&prefer=${encodeURIComponent(prefer)}`,
        { headers: { Authorization: `Bearer ${mei.sessionToken}` } },
      );
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ error: "invalid_request" });
    }
    const preferred = await service.fetch(`${TASKS_SEARCH_PATH}?q=checkout&prefer=w1,w2`, {
      headers: { Authorization: `Bearer ${mei.sessionToken}` },
    });
    expect(preferred.status).toBe(200);
    const anonymous = await service.fetch(`${TASKS_SEARCH_PATH}?q=checkout`);
    expect(anonymous.status).toBe(401);

    // After leaving, the Workspace's Tasks are no longer returned.
    const left = await service.fetch(`/v1/workspaces/${payments.id}/leave`, {
      method: "POST",
      headers: { Authorization: `Bearer ${leen.sessionToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(left.status).toBe(200);
    const afterLeaving = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, leen.sessionToken),
      query: "checkout",
    });
    expect(afterLeaving).toEqual({ hits: [], incomplete: false });
  });

  it("caps the response at the result limit and puts the best match first", async () => {
    const service = await startService();
    activeService = service;
    const d1 = await service.d1();
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const workspace = await createWorkspaceViaApi(service, mei.sessionToken, {
      name: "Bulk",
      key: "BLK",
    });
    const titles = Array.from(
      { length: TASK_SEARCH_RESULT_LIMIT + 5 },
      (_, index) => `Deploy step ${String(index + 1)}`,
    );
    await withTasks(service, mei.sessionToken, workspace.id, ["Unrelated", ...titles, "deploy"]);

    const result = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, mei.sessionToken),
      query: "deploy",
    });
    expect(result.hits).toHaveLength(TASK_SEARCH_RESULT_LIMIT);
    expect(result.hits.map(({ title }) => title)).not.toContain("Unrelated");

    // The Task created last still leads when its identifier is typed: relevance, not creation order, picks the top hit.
    const last = `BLK-${String(titles.length + 2)}`;
    const byIdentifier = await searchWorkspaceTasks({
      origin: service.origin.origin,
      fetch: accountFetch(service, mei.sessionToken),
      query: last.toLowerCase(),
    });
    expect(byIdentifier.hits[0]).toMatchObject({ identifier: last, title: "deploy" });
  });
});
