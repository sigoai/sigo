import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "./api.ts";

export { CloudEnvironmentDO } from "./cloud-environment.ts";
export { CollabRoom } from "./collab-room.ts";
export { ExplainerReportIntake } from "./explainer-report-intake.ts";
export { ExplainerStore } from "./explainer-store.ts";
export { WorkspaceGrants } from "./workspace-grants.ts";
export { WorkspaceStore } from "./workspace-store.ts";

interface Env extends ApiEnv {
  /**
   * Private `RelayControl` entrypoint of `sigo-relay` (ADR-0040). A service binding keeps every call to live
   * Relay state behind one typed RPC surface owned by Relay, instead of letting the API address `EnvironmentRelay`
   * Durable Objects of another script directly.
   */
  RELAY_CONTROL: RelayControlPort;
}

export default {
  fetch(request, env, context) {
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(controller, env, context) {
    context.waitUntil(sweepApi(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
