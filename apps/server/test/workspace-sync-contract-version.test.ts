// Contract version handshake (ADR-0090) against the built sigo-server in Miniflare, and the path an
// outdated client takes through it.
import "fake-indexeddb/auto";
import {
  createTaskOptimistically,
  TASK_SYNC_COLLECTIONS,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import { CREATE_TASK_MUTATION } from "@sigo/tasks/contract";
import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
} from "@sigo/workspaces/client";
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncPath,
  workspaceSyncRpcBasePath,
} from "@sigo/workspaces/contract";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { createControllableMiniflareNetwork } from "./workspace-sync-test-network.ts";

const CURRENT = WORKSPACE_SYNC_CONTRACT_VERSION;
const UNSERVED = WORKSPACE_SYNC_CONTRACT_OLDEST_VERSION - 1;
const refusal = { type: "upgrade_required", requiredVersion: CURRENT };

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function setup() {
  const started = await startService();
  service = started;
  const d1 = await started.d1();
  const owner = await createTestAccount(d1, { name: "Alice", email: "alice@example.com" });
  const outsider = await createTestAccount(d1, { name: "Mallory", email: "mallory@example.com" });
  const created = await started.fetch("/v1/workspaces", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
  });
  const workspace = z.object({ id: z.string() }).parse(await created.json());
  return { service: started, owner, outsider, workspaceId: workspace.id };
}

function upgrade(target: TestService, workspaceId: string, protocols: string, bearer?: string) {
  return target.dispatchApi(workspaceSyncPath(workspaceId), {
    headers: {
      Upgrade: "websocket",
      "x-sigo-recovery-generation": "1",
      ...(protocols && { "Sec-WebSocket-Protocol": protocols }),
      ...(bearer && { Authorization: `Bearer ${bearer}` }),
    },
  });
}

function pull(
  target: TestService,
  workspaceId: string,
  token: string,
  version?: string,
  sinceSeq = 0,
) {
  return target.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/pull`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "x-sigo-recovery-generation": "1",
      ...(version !== undefined && { [WORKSPACE_SYNC_CONTRACT_HEADER]: version }),
    },
    body: JSON.stringify({ json: { sinceSeq, recoveryGeneration: 1 } }),
  });
}

/** Collects everything the Service sends until it closes the socket. */
async function drain(response: Awaited<ReturnType<typeof upgrade>>) {
  const socket = response.webSocket;
  if (!socket) throw new Error(`Expected a WebSocket, got ${String(response.status)}.`);
  const messages: unknown[] = [];
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.addEventListener("message", ({ data }) => messages.push(JSON.parse(String(data))));
    socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }));
  });
  socket.accept();
  return { ...(await closed), messages };
}

describe("Workspace sync contract version", () => {
  it("connects the current version and refuses one it does not serve after membership", async () => {
    const { service: target, owner, outsider, workspaceId } = await setup();
    const token = owner.sessionToken;

    const current = await upgrade(target, workspaceId, `${WORKSPACE_SYNC_PROTOCOL}, ${token}`);
    expect(current.status).toBe(101);
    expect(current.headers.get("Sec-WebSocket-Protocol")).toBe(WORKSPACE_SYNC_PROTOCOL);
    current.webSocket?.accept();
    current.webSocket?.close();

    for (const version of [UNSERVED, CURRENT + 1]) {
      const protocol = `sigo-workspace-sync.v${String(version)}`;
      const refused = await upgrade(target, workspaceId, `${protocol}, ${token}`);
      expect(refused.status).toBe(101);
      // A browser only delivers the refusal when its own subprotocol is selected.
      expect(refused.headers.get("Sec-WebSocket-Protocol")).toBe(protocol);
      expect(await drain(refused)).toEqual({
        code: 4426,
        reason: "sync_contract_mismatch",
        messages: [refusal],
      });

      const rpc = await pull(target, workspaceId, token, String(version));
      expect(rpc.status).toBe(426);
      expect(await rpc.json()).toEqual(refusal);

      // The version check never tells a non-member that the Workspace exists.
      const hidden = await upgrade(target, workspaceId, `${protocol}, ${outsider.sessionToken}`);
      expect(hidden.status).toBe(404);
      const hiddenRpc = await pull(target, workspaceId, outsider.sessionToken, String(version));
      expect(hiddenRpc.status).toBe(404);
    }

    // A client that states no version predates the handshake.
    expect(await drain(await upgrade(target, workspaceId, "", token))).toMatchObject({
      code: 4426,
      messages: [refusal],
    });
    expect((await pull(target, workspaceId, token)).status).toBe(426);
    expect((await pull(target, workspaceId, token, String(CURRENT))).status).toBe(200);
  });

  it("keeps v8 Project Activity readable after a v9 outcome write", async () => {
    const { service: target, owner, workspaceId } = await setup();
    const token = owner.sessionToken;
    const projectId = crypto.randomUUID();
    const send = (version: number, type: string, payload: object, workspace = workspaceId) =>
      target.fetch(`${workspaceSyncRpcBasePath(workspace)}/mutate`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "x-sigo-recovery-generation": "1",
          [WORKSPACE_SYNC_CONTRACT_HEADER]: String(version),
        },
        body: JSON.stringify({
          json: { mutationId: crypto.randomUUID(), type, payload, recoveryGeneration: 1 },
        }),
      });
    const mutate = async (version: number, type: string, payload: object) => {
      const response = await send(version, type, payload);
      expect(response.status).toBe(200);
      const json = z
        .object({ json: z.object({ seq: z.number(), result: z.unknown() }) })
        .parse(await response.json()).json;
      return json;
    };
    const legacy = await target.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-sigo-recovery-generation": "1",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: "8",
      },
      body: JSON.stringify({
        json: {
          mutationId: crypto.randomUUID(),
          type: "projects.create",
          payload: { id: projectId, name: "Payments", briefMarkdown: "Retain these notes" },
          recoveryGeneration: 1,
        },
      }),
    });
    expect(legacy.status).toBe(400);
    expect(await legacy.text()).toContain("Update Sigo");
    const legacyGoal = "First. Second. Third.";
    expect(
      (
        await send(CURRENT, "projects.create", {
          id: projectId,
          name: "Payments",
          summary: legacyGoal,
        })
      ).status,
    ).toBe(400);
    const created = await mutate(8, "projects.create", {
      summary: legacyGoal,
      briefMarkdown: "",
      id: projectId,
      name: "Payments",
      status: "backlog",
    });
    expect(created.result).toMatchObject({
      project: { id: projectId, status: "planned", briefMarkdown: "" },
    });
    const renamed = await mutate(CURRENT, "projects.update", { id: projectId, name: "Checkout" });
    expect(renamed.result).toMatchObject({ project: { name: "Checkout", summary: legacyGoal } });
    expect(
      (await send(CURRENT, "projects.update", { id: projectId, summary: "一。二。三。" })).status,
    ).toBe(400);
    const olderGoal = await mutate(8, "projects.update", {
      id: projectId,
      summary: "一。二。三。",
    });
    expect(olderGoal.result).toMatchObject({ project: { summary: "一。二。三。" } });
    for (const version of ["8", String(CURRENT)]) {
      const snapshot = await pull(target, workspaceId, token, version);
      expect(await snapshot.json()).toMatchObject({
        json: {
          collections: expect.arrayContaining([
            {
              collection: "projects",
              items: [expect.objectContaining({ id: projectId, summary: "一。二。三。" })],
            },
          ]),
        },
      });
    }
    await mutate(8, "projects.update", { id: projectId, status: "in_progress" });
    const updated = await mutate(8, "projects.update", { id: projectId, status: "backlog" });
    expect(updated.result).toMatchObject({
      project: { id: projectId, status: "planned", briefMarkdown: "" },
    });
    const planned = await pull(target, workspaceId, token, "8", created.seq);
    expect(await planned.json()).toMatchObject({
      json: {
        changes: expect.arrayContaining([
          expect.objectContaining({
            collection: "projects",
            payload: expect.objectContaining({ status: "planned", briefMarkdown: "" }),
          }),
        ]),
      },
    });
    const noLead = await mutate(CURRENT, "projects.update", { id: projectId, leadAccountId: null });
    const lead = await mutate(CURRENT, "projects.update", {
      id: projectId,
      leadAccountId: owner.accountId,
    });
    const leadChange = { kind: "lead", fromValue: null, toValue: owner.accountId };
    const latest = await pull(target, workspaceId, token, String(CURRENT), noLead.seq);
    expect(await latest.json()).toMatchObject({
      json: {
        changes: [
          { collection: "projects" },
          {
            collection: "project_events",
            payload: { ...leadChange, details: { kind: "lead", toName: owner.name } },
          },
        ],
      },
    });
    const old = await pull(target, workspaceId, token, "8", noLead.seq);
    const oldDelta = await old.json();
    expect(oldDelta).toMatchObject({
      json: {
        changes: [
          { collection: "projects" },
          { collection: "project_events", payload: leadChange },
        ],
      },
    });
    expect(JSON.stringify(oldDelta)).not.toContain("details");
    expect(lead.seq).toBeGreaterThan(noLead.seq);
    const outcomeId = crypto.randomUUID();
    await mutate(CURRENT, "projects.addOutcome", {
      projectId,
      id: outcomeId,
      sentence: "Receipt sent",
    });
    const evidence = {
      id: crypto.randomUUID(),
      projectId,
      outcomeId,
      kind: "link",
      url: "https://example.org/receipt",
    };
    const documentId = crypto.randomUUID();
    const document = {
      id: crypto.randomUUID(),
      projectId,
      outcomeId,
      kind: "document",
      documentId,
    };
    const attach = (payload: object) => send(CURRENT, "projects.addEvidence", payload);
    const foreign = await target.fetch("/v1/workspaces", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Reports", key: "REP", address: "reports", color: "tile-1" }),
    });
    expect(foreign.status).toBe(201);
    const foreignId = z.object({ id: z.string() }).parse(await foreign.json()).id;
    expect(
      (await send(CURRENT, "documents.create", { id: documentId, title: "Private" }, foreignId))
        .status,
    ).toBe(200);
    expect((await attach(document)).status).toBe(404);
    expect((await attach({ ...evidence, url: "javascript:alert(1)" })).status).toBe(400);
    await mutate(CURRENT, "projects.addEvidence", evidence);
    const decisionId = crypto.randomUUID();
    const decision = await mutate(CURRENT, "projects.addDecision", {
      projectId,
      id: decisionId,
      text: "Pay daily",
    });
    const changedGoal = await mutate(CURRENT, "projects.update", {
      id: projectId,
      summary: "No duplicate charges",
    });
    const snapshot = await pull(target, workspaceId, token, "8");
    const olderSnapshot = await snapshot.json();
    expect(JSON.stringify(olderSnapshot)).not.toContain("details");
    expect(JSON.stringify(olderSnapshot)).not.toContain("evidence_added");
    // v8 ignores collections it does not subscribe to. Its Activity must contain only v8 kinds.
    expect(JSON.stringify(olderSnapshot)).not.toContain("evidence_removed");
    expect(JSON.stringify(olderSnapshot)).not.toContain("decision_added");
    expect(JSON.stringify(olderSnapshot)).not.toContain('"kind":"goal"');
    expect(olderSnapshot).toMatchObject({
      json: {
        collections: expect.arrayContaining([
          {
            collection: "projects",
            items: [
              expect.objectContaining({ id: projectId, status: "planned", briefMarkdown: "" }),
            ],
          },
          {
            collection: "project_events",
            items: expect.arrayContaining([expect.objectContaining({ kind: "name" })]),
          },
        ]),
      },
    });
    const delta = await pull(target, workspaceId, token, "8", lead.seq);
    expect(await delta.json()).toMatchObject({
      json: {
        changes: [
          { collection: "project_outcomes", seq: lead.seq + 1 },
          { collection: "project_events", op: "delete", payload: null, seq: lead.seq + 2 },
          { collection: "project_evidence", op: "upsert", seq: lead.seq + 3 },
          { collection: "project_events", op: "delete", payload: null, seq: lead.seq + 4 },
          { collection: "project_decisions", seq: decision.seq - 1 },
          { collection: "project_events", op: "delete", payload: null, seq: decision.seq },
          {
            collection: "projects",
            op: "upsert",
            payload: { summary: "No duplicate charges" },
            seq: changedGoal.seq - 1,
          },
          { collection: "project_events", op: "delete", payload: null, seq: changedGoal.seq },
        ],
      },
    });
    const localId = crypto.randomUUID();
    await mutate(CURRENT, "documents.create", { id: localId, title: "Runbook" });
    expect((await attach({ ...document, documentId: localId })).status).toBe(200);
    await mutate(CURRENT, "documents.delete", { id: localId });
    expect(
      (await attach({ ...document, documentId: localId, id: crypto.randomUUID() })).status,
    ).toBe(404);
    const id = crypto.randomUUID();
    const before = await mutate(CURRENT, "tasks.create", {
      id,
      title: "Check",
      projectId,
      outcomeId,
    });
    await mutate(8, "tasks.update", { id, title: "Verify" });
    const older = await pull(target, workspaceId, token, "8", before.seq);
    const current = await pull(target, workspaceId, token, String(CURRENT), before.seq);
    const data = z.object({
      json: z.object({
        changes: z.array(z.object({ collection: z.string(), payload: z.unknown() })),
      }),
    });
    const task = async (response: Response) =>
      data.parse(await response.json()).json.changes.find((change) => change.collection === "tasks")
        ?.payload;
    expect(await task(older)).toEqual(expect.not.objectContaining({ outcomeId }));
    expect(await task(current)).toMatchObject({ id, title: "Verify", projectId, outcomeId });
    const query = async (version: number) => {
      const response = await target.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/query`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "x-sigo-recovery-generation": "1",
          [WORKSPACE_SYNC_CONTRACT_HEADER]: String(version),
        },
        body: JSON.stringify({
          json: { type: "tasks.getContext", payload: { taskId: id }, recoveryGeneration: 1 },
        }),
      });
      expect(response.status).toBe(200);
      return z
        .object({ json: z.object({ result: z.object({ project: z.unknown() }) }) })
        .parse(await response.json()).json.result.project;
    };
    expect(await query(8)).toEqual({ id: projectId, defaultRepository: null, briefMarkdown: "" });
    expect(await query(CURRENT)).toEqual({ id: projectId, defaultRepository: null });
  });

  it("lets browsers send the version header across origins", async () => {
    const { service: target, workspaceId } = await setup();
    const response = await target.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/pull`, {
      method: "OPTIONS",
      headers: {
        Origin: "sigo-app://web",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": WORKSPACE_SYNC_CONTRACT_HEADER,
      },
    });
    expect(response.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain(
      WORKSPACE_SYNC_CONTRACT_HEADER.toLowerCase(),
    );
  });

  it("stops an outdated client, keeps its Tasks readable, and never loses a queued change", async () => {
    const { service: target, owner, workspaceId } = await setup();
    const network = createControllableMiniflareNetwork(target);
    const indexedDB = new IDBFactory();
    let connections = 0;
    // The Service moves ahead of this client: the same build now states an older version.
    let outdated = false;
    const states = (value: string) =>
      outdated ? value.replace(/v\d+$/, `v${String(UNSERVED)}`) : value;
    const options = {
      workspaceId,
      serviceOrigin: target.origin.origin,
      getToken: () => owner.sessionToken,
      collections: TASK_SYNC_COLLECTIONS,
      indexedDB,
      broadcastChannel: null,
      reconnectBaseDelayMs: 5,
      connectWebSocket: (url, protocols, headers) => {
        connections += 1;
        return network.connectWebSocket(url, protocols.map(states), headers);
      },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        if (outdated) request.headers.set(WORKSPACE_SYNC_CONTRACT_HEADER, String(UNSERVED));
        return network.fetch(request);
      },
    } satisfies OpenWorkspaceSyncSessionOptions;

    const session = openWorkspaceSyncSession(options);
    await session.ready;
    const created = createTaskOptimistically(session, { title: "Refund export" });
    await created.confirmed;
    await session.waitForOutboxIdle();

    network.setOnline(false);
    await expect.poll(() => session.getStatus()).toBe("disconnected");
    const offlineEdit = updateTaskOptimistically(session, {
      id: created.id,
      title: "Refund export v2",
    });
    void offlineEdit.confirmed.catch(() => undefined);
    await expect.poll(() => session.getPendingCount()).toBe(1);

    outdated = true;
    network.setOnline(true);
    session.reconnect();
    await expect.poll(() => session.getStatus()).toBe("upgrade-required");

    const titles = (from: typeof session) =>
      from
        .getCollection(tasksCollectionDescriptor)
        .list()
        .map(({ title }) => title);
    expect(titles(session)).toEqual(["Refund export v2"]);
    const refused = { mutationId: "late", type: CREATE_TASK_MUTATION, payload: {} };
    await expect(session.mutate(refused)).rejects.toThrow("Update Sigo to continue.");
    await expect(session.mutateOverHttp(refused)).rejects.toThrow("Update Sigo to continue.");
    expect(session.getPendingCount()).toBe(1);

    // It neither retries by itself nor when the network or the person asks again.
    const attempts = connections;
    session.reconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(connections).toBe(attempts);
    expect(network.sentMutationCounts.get(offlineEdit.mutationId)).toBeUndefined();
    session.close();

    // Reopening the outdated client still shows the Tasks and the queued change.
    const reopened = openWorkspaceSyncSession(options);
    await reopened.localReady;
    expect(titles(reopened)).toEqual(["Refund export v2"]);
    await expect.poll(() => reopened.getStatus()).toBe("upgrade-required");
    expect(reopened.getPendingCount()).toBe(1);
    reopened.close();

    // Once the versions match again the queued change reaches the Service.
    outdated = false;
    const updated = openWorkspaceSyncSession(options);
    await updated.ready;
    await updated.waitForOutboxIdle();
    expect(network.sentMutationCounts.get(offlineEdit.mutationId)).toBe(1);
    const stored = await pull(target, workspaceId, owner.sessionToken, String(CURRENT));
    expect(JSON.stringify(await stored.json())).toContain("Refund export v2");
    updated.close();
  });
});
