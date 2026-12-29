import { z } from "zod";

import worker from "../../src/workspace-backup-worker.ts";
import { verifiedWorkspacePoint } from "../../src/workspace-backup.ts";
import { rebuildWorkspaceCandidate } from "../../src/workspace-rebuild.ts";

// Private integration fixture only. Deliberately read an older signed point
// after the next scheduled capture invalidates all local page tokens.
export default {
  ...worker,
  async fetch(request: Request, env: Parameters<typeof worker.fetch>[1]) {
    if (new URL(request.url).pathname !== "/rebuild") return worker.fetch(request, env);
    const { id, pointId } = z
      .object({ id: z.string(), pointId: z.uuid() })
      .parse(await request.json());
    const point = await verifiedWorkspacePoint(env, id, pointId);
    const journal = env.WORKSPACE_GRANTS.getByName(id);
    const command = {
      type: "freeze" as const,
      bindingId: id,
      recoveryGeneration: 1,
      operationId: crypto.randomUUID(),
    };
    await journal.recovery(id, command);
    const frozen = await journal.recovery(id, command);
    if (frozen?.phase !== "frozen") throw new Error("Fixture freeze failed");
    return Response.json(await rebuildWorkspaceCandidate(env, point, frozen));
  },
};
