import type { SpaceEntitlement } from "@sigo/spaces/server";

import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "../../src/api.ts";

export { CloudEnvironmentDO } from "../../src/api.ts";

// Test-only Worker entry: the official API Worker with a Space entitlement that refuses every write, so tests can
// exercise `ENTITLEMENT_REQUIRED`. Built to `dist/test/` next to the real bundle and never deployed; production has no
// switch that reaches this entitlement.

const denyAllWrites: SpaceEntitlement = { allowsWrites: () => Promise.resolve(false) };

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  fetch(request, env, context) {
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      spaceEntitlement: denyAllWrites,
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
