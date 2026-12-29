import { expect, it } from "vitest";

import { listCollabRevisions } from "./client.ts";

it("distinguishes an incompatible history contract from a retryable request", async () => {
  const request = listCollabRevisions({
    workspaceId: "workspace",
    roomId: "task-description:task",
    serviceOrigin: "https://service.example",
    getToken: () => "token",
    fetch: () =>
      Promise.resolve(
        Response.json({ type: "upgrade_required", requiredVersion: 2 }, { status: 426 }),
      ),
  });
  await expect(request).rejects.toMatchObject({ status: 426, requiredVersion: 2 });
});
