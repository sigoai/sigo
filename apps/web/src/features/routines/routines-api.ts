import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import type { RoutineApiTransport } from "@sigo/routines/client";
import { useBotRoutines as useSharedRoutines } from "@sigo/routines/headless";

import { pageOrigin } from "../account/page-location.ts";
import { DAEMON_PROTOCOL } from "../environment/daemon-protocol.ts";
import {
  computerClient,
  environmentKey,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** Build a `RoutineApiTransport` over an `EnvironmentClient` (local owner or trusted device via Relay). */
export function createWebRoutineTransport(client: EnvironmentClient): RoutineApiTransport {
  const orpcTransport: RoutineApiTransport = {
    async postJson(path, body, signal) {
      const payload = body !== null && typeof body === "object" ? body : {};
      return client.api
        .post(path, {
          json: { ...payload },
          ...(signal && { signal }),
        })
        .json();
    },
  };

  if (DAEMON_PROTOCOL !== "proto" || client.target.via !== "local") {
    return orpcTransport;
  }

  return {
    async postJson(path, body, signal) {
      const { createProtoRoutineTransport, PROTO_ROUTINE_PATHS } =
        await import("@sigo/routines/proto");
      if (!PROTO_ROUTINE_PATHS.has(path)) {
        return orpcTransport.postJson(path, body, signal);
      }
      const transport = createProtoRoutineTransport(
        (active) =>
          createLoopbackChannelCarrier(
            new URL(pageOrigin()),
            active ?? new AbortController().signal,
          ),
        orpcTransport,
      );
      return transport.postJson(path, body, signal);
    },
  };
}

/** Query and mutations for a Bot's standing Routines (`Triggers and automations`). */
export function useBotRoutines(environmentId: string, botId: string, enabled = true) {
  const client = computerClient(useWorkbench(), environmentId);
  return useSharedRoutines(
    environmentKey(client.target),
    createWebRoutineTransport(client),
    botId,
    enabled,
  );
}
