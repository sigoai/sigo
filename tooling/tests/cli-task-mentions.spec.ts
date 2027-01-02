import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  CREATE_TASK_MUTATION,
  LIST_TASK_EVENTS_QUERY,
  listTaskEventsResultSchema,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  workspaceInviteLinkSchema,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

// `@Name` in `sigo task comment` (decision 0215). The command reads the members from the Service.

test("the CLI mentions a member, and names the candidates when several share the name", async () => {
  const root = mkdtempSync("/tmp/sigo-cli-mentions-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  try {
    const db = await service.d1();
    const [mei, sam, guest] = await Promise.all(
      ["Mei Chen", "Sam Hill", "Sam Lake"].map((name) => createTestAccount(db, { name })),
    );
    if (!mei || !sam || !guest) throw new Error("No accounts.");
    const headersOf = ({ sessionToken }: { readonly sessionToken: string }) => ({
      Authorization: `Bearer ${sessionToken}`,
      "Content-Type": "application/json",
    });
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: headersOf(mei),
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    const { id } = workspaceSchema.parse(await created.json());
    const invite = await service.fetch(`/v1/workspaces/${id}/invite-link`, {
      method: "PUT",
      headers: headersOf(mei),
      body: JSON.stringify({ enabled: true, role: "guest", expires: "7d" }),
    });
    const link = workspaceInviteLinkSchema.parse(await invite.json());
    if (!link.enabled || !link.token) throw new Error("No invite link.");
    for (const person of [sam, guest]) {
      const joined = await service.fetch("/v1/workspaces/invite-link/join", {
        method: "POST",
        headers: headersOf(person),
        body: JSON.stringify({ token: link.token }),
      });
      expect(joined.status).toBe(200);
    }
    const client = createWorkspaceHttpClient({
      workspaceId: id,
      serviceOrigin: service.origin.origin,
      getToken: () => mei.sessionToken,
    });
    for (const [taskId, title] of [
      ["click", "Fix Safari pay click"],
      ["refund", "Refund flow"],
    ])
      await client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: { id: taskId, title },
      });

    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: headersOf(guest),
      body: JSON.stringify({ name: "Mention acceptance", expiresInDays: 30 }),
    });
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());

    // A Guest, without a Host daemon.
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "unused-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: id,
    };
    const comment = (text: string) =>
      runSigoCapture(env, ["task", "comment", "PAY-1", text, "--json"]);

    const shared = comment("@sam please");
    expect(shared.code, shared.output).toBe(2);
    expect(JSON.parse(shared.stdout)).toMatchObject({
      error: {
        // A Guest does not see the addresses of the others.
        message: expect.stringMatching(
          /^@sam is the name of 2 members: (?=.*Sam Hill \(@\S+\))(?=.*Sam Lake \(@\S+\))/,
        ),
      },
    });

    const posted = comment(
      `@mei see \`@Sam\`, @types/node and [PAY-2](sigo://task/refund). @Sam Hill and @${guest.accountId} too`,
    );
    expect(posted.code, posted.output).toBe(0);
    expect(JSON.parse(posted.stdout)).toMatchObject({
      queued: false,
      comment: {
        body: `[@Mei Chen](sigo://member/${mei.accountId}) see \`@Sam\`, @types/node and [PAY-2](sigo://task/refund). [@Sam Hill](sigo://member/${sam.accountId}) and [@Sam Lake](sigo://member/${guest.accountId}) too`,
      },
    });
    const viewed = runSigoCapture(env, ["task", "view", "PAY-1", "--json"]);
    expect(JSON.parse(viewed.stdout)).toMatchObject({ commentThreads: [{ comments: [{}] }] });

    const { result } = await client.query({
      type: LIST_TASK_EVENTS_QUERY,
      payload: { taskId: "refund" },
    });
    expect(listTaskEventsResultSchema.parse(result).events.at(-1)).toMatchObject({
      kind: "mentioned",
      actorAccountId: guest.accountId,
      payload: { mentionedIn: { identifier: "PAY-1" } },
    });
  } finally {
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
