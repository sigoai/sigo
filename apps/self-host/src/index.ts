import {
  createRelayControl,
  handleRelayRequest,
  isRelayPath,
  type RelayEnv,
} from "@sigo/relay-worker/relay";
import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "@sigo/server/api";

export {
  CloudEnvironmentDO,
  CollabRoom,
  ExplainerReportIntake,
  ExplainerStore,
  WorkspaceStore,
  WorkspaceGrants,
} from "@sigo/server/api";
export { EnvironmentRelay } from "@sigo/relay-worker/relay";

/**
 * Self-hosted Service (ADR-0040): the API and Relay roles in one Worker behind one URL. Discovery advertises this
 * Worker's own origin as `relay` because `SIGO_RELAY_ORIGIN` is never configured here. The API reaches Relay state
 * in process, so the bundle has no service bindings, not even to itself.
 */
type Env = ApiEnv & RelayEnv;

export default {
  fetch(request, env, context) {
    if (isRelayPath(new URL(request.url))) return handleRelayRequest(request, env, context);
    const relay: RelayControlPort = createRelayControl(env.ENVIRONMENT_RELAY);
    return handleApiRequest(request, env, relay, {
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(controller, env, context) {
    context.waitUntil(sweepApi(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
