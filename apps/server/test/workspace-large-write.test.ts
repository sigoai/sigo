// The built sigo-server in Miniflare: SQLite in a Durable Object refuses a row above 2 MB, Node's SQLite does not.
import {
  CREATE_TASK_MUTATION,
  createTaskResultSchema,
  MANUAL_ORDER_TASKS_MUTATION,
} from "@sigo/tasks/contract";
import { workspaceSyncRpcBasePath } from "@sigo/workspaces/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { createWorkspaceViaApi } from "./collab-room-helpers.ts";
import { startService, type TestService } from "./service.ts";
import { initialWorkspaceSyncRequest } from "./workspace-sync-request.ts";

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

it("creates a Task when shortening the order keys rewrites more than 2 MB of Tasks", async () => {
  const started = await startService({});
  service = started;
  const owner = await createTestAccount(await started.d1(), { name: "Ada" });
  const workspace = await createWorkspaceViaApi(started, owner.sessionToken, {
    name: "Payments",
    key: "PAY",
  });
  const mutate = async (mutationId: string, type: string, payload: object) => {
    const response = await started.fetch(
      `${workspaceSyncRpcBasePath(workspace.id)}/mutate`,
      initialWorkspaceSyncRequest(
        { Authorization: `Bearer ${owner.sessionToken}` },
        { mutationId, type, payload },
      ),
    );
    expect(response.status).toBe(200);
    return z
      .object({
        json: z.object({
          result: z.unknown(),
          changes: z.array(z.object({ entityId: z.string() })),
        }),
      })
      .parse(await response.json()).json;
  };
  const large = ["one", "two", "three", "four", "five"];
  for (const id of large)
    await mutate(id, CREATE_TASK_MUTATION, {
      id,
      title: id,
      descriptionSource: "markdown",
      descriptionMarkdown: "x".repeat(500_000),
    });
  // The next Task goes before this one, with a key above the 64 characters that a key may have.
  await mutate("move", MANUAL_ORDER_TASKS_MUTATION, {
    positions: [{ id: "one", manualOrderKey: `${"0".repeat(62)}1` }],
  });

  const task = { id: "next", title: "Next" };
  const created = await mutate("next", CREATE_TASK_MUTATION, task);
  expect(createTaskResultSchema.parse(created.result).task.manualOrderKey.length).toBeLessThan(5);
  const rewritten = created.changes.map(({ entityId }) => entityId);
  expect(rewritten).toEqual(expect.arrayContaining([...large, "next"]));

  const repeated = await mutate("next", CREATE_TASK_MUTATION, task);
  expect(repeated.changes).toEqual(created.changes);
}, 60_000);
