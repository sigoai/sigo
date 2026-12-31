import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceInboxOutputSchema,
  workspaceSyncRpcBasePath,
} from "@sigo/workspaces/contract";
import { expect, onTestFinished } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService } from "./service.ts";
import { alertAfter } from "./workspace-push-helpers.ts";
import { createWorkspaceViaApi, joinMemberViaInviteLink } from "./workspace-tasks-helpers.ts";

export const SECRET = "the launch code is 4711";

/** Ada, Bea and Cem in one Workspace with one Task, on a Service that records what it sends. */
export async function setup(outbound?: (request: Request) => Promise<Response>) {
  const service = await startService({ email: "recording", ...(outbound && { outbound }) });
  onTestFinished(() => service.dispose());
  const d1 = await service.d1();
  const people = {
    ada: await createTestAccount(d1, { name: "Ada", email: "ada@example.com" }),
    bea: await createTestAccount(d1, { name: "Bea", email: "bea@example.com" }),
    cem: await createTestAccount(d1, { name: "Cem", email: "cem@example.com" }),
  };
  const { ada, bea, cem } = people;
  const open = async (key: string, name: string) => {
    const workspace = await createWorkspaceViaApi(service, bea.sessionToken, { key, name });
    for (const { sessionToken } of [ada, cem])
      await joinMemberViaInviteLink(service, bea.sessionToken, sessionToken, workspace.id);
    return workspace;
  };
  const request = (account: TestAccount, method: string, path: string, body?: object) =>
    service.fetch(path, {
      method,
      headers: {
        Origin: "https://web.test",
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
        "x-sigo-recovery-generation": "1",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const send = async (account: TestAccount, workspaceId: string, type: string, payload: object) => {
    const mutationId = crypto.randomUUID();
    const response = await request(
      account,
      "POST",
      `${workspaceSyncRpcBasePath(workspaceId)}/mutate`,
      { json: { recoveryGeneration: 1, mutationId, type, payload } },
    );
    expect(response.status).toBe(200);
  };
  const inbox = async (token: string) => {
    const response = await service.fetch("/v1/workspaces/inbox", {
      headers: { Origin: "https://web.test", Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    return workspaceInboxOutputSchema.strict().parse(await response.json());
  };
  /** All that D1 keeps about who waits. */
  const stored = async () =>
    JSON.stringify(
      (await d1.prepare("SELECT * FROM workspace_mention_summaries ORDER BY account_id").all())
        .results,
    );
  const mention = (account: TestAccount, workspaceId: string, id: string, more: object = {}) =>
    send(bea, workspaceId, "comments.post", {
      id,
      subject: { kind: "task", id: "task" },
      body: `[@You](sigo://member/${account.accountId}) ${SECRET}`,
      ...more,
    });
  const payments = await open("PAY", "Payments");
  /** Skips the wait before an alert is sent, or before a failed one is sent again. */
  const after = (ms: number) => alertAfter(service, payments.id, ms);
  await send(bea, payments.id, "tasks.create", { id: "task", title: "Pay suppliers" });
  return {
    ...people,
    service,
    d1,
    open,
    request,
    send,
    inbox,
    stored,
    mention,
    payments,
    alertAfter: after,
  };
}
