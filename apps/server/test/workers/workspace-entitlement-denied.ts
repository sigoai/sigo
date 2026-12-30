export { WorkspaceGrants } from "../../src/api.ts";
import type { WorkspaceEntitlement } from "@sigo/workspaces/server";

import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "../../src/api.ts";

export { CloudEnvironmentDO, CollabRoom, ExplainerStore, WorkspaceStore } from "../../src/api.ts";

// Test-only Worker entry: the official API Worker with a Workspace entitlement that refuses every write, so tests can
// exercise `ENTITLEMENT_REQUIRED`. Built to `dist/test/` next to the real bundle and never deployed; production has no
// switch that reaches this entitlement.

const denyAllWrites: WorkspaceEntitlement = { allowsWrites: () => Promise.resolve(false) };

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  fetch(request, env, context) {
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      workspaceEntitlement: denyAllWrites,
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
