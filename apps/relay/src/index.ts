import { handleRelayRequest, type RelayEnv } from "./relay.ts";

export { EnvironmentRelay } from "./environment-relay.ts";
export { RelayControl } from "./relay-control.ts";

export default {
  fetch(request, env, ctx) {
    return handleRelayRequest(request, env, ctx);
  },
} satisfies ExportedHandler<RelayEnv>;
