import type { ConnectorApiTransport } from "@sigo/connectors/client";
import { useBotConnectors as useSharedConnectors } from "@sigo/connectors/headless";
import { createLoopbackChannelCarrier } from "@sigo/relay/channel-client";
import { useEffect } from "react";
import { z } from "zod";

import { pageOrigin } from "../account/page-location.ts";
import { DAEMON_PROTOCOL } from "../environment/daemon-protocol.ts";
import {
  computerClient,
  environmentKey,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

const PENDING_OAUTH_STORAGE_KEY = "sigo:connector-oauth-pending";
const PENDING_OAUTH_RESULT_KEY = "sigo:connector-oauth-result";

const pendingOAuthSchema = z.object({
  environmentId: z.string().min(1),
  botId: z.string().min(1).optional(),
  returnPath: z.string().min(1),
  state: z.string().min(1),
});

const pendingOAuthResultSchema = z.object({
  environmentId: z.string().min(1),
  state: z.string().min(1),
  code: z.string().min(1),
});

export type PendingConnectorOAuth = z.infer<typeof pendingOAuthSchema>;
export type PendingConnectorOAuthResult = z.infer<typeof pendingOAuthResultSchema>;

export function savePendingConnectorOAuth(record: PendingConnectorOAuth): void {
  try {
    sessionStorage.setItem(PENDING_OAUTH_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
}

export function takePendingConnectorOAuth(): PendingConnectorOAuth | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_OAUTH_STORAGE_KEY);
    sessionStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = pendingOAuthSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function savePendingConnectorOAuthResult(record: PendingConnectorOAuthResult): void {
  try {
    sessionStorage.setItem(PENDING_OAUTH_RESULT_KEY, JSON.stringify(record));
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
}

export function takePendingConnectorOAuthResult(
  environmentId: string,
): PendingConnectorOAuthResult | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_OAUTH_RESULT_KEY);
    if (!raw) return undefined;
    const parsed = pendingOAuthResultSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.environmentId !== environmentId) return undefined;
    sessionStorage.removeItem(PENDING_OAUTH_RESULT_KEY);
    return parsed.data;
  } catch {
    return undefined;
  }
}

/** Build a `ConnectorApiTransport` over an `EnvironmentClient` (proof-free for local owner, `bots` proof via Relay). */
export function createWebConnectorTransport(client: EnvironmentClient): ConnectorApiTransport {
  const orpcTransport: ConnectorApiTransport = {
    async postJson(path, body, signal) {
      return client.api
        .post(path, {
          json: { ...body },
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
      const { createProtoConnectorTransport, PROTO_CONNECTOR_PATHS } =
        await import("@sigo/connectors/proto");
      if (!PROTO_CONNECTOR_PATHS.has(path)) {
        return orpcTransport.postJson(path, body, signal);
      }
      const transport = createProtoConnectorTransport(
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

/** Query and mutations for environment Connections, per-Bot grants, and owner-added remote MCP servers. */
export function useBotConnectors(environmentId: string, botId: string) {
  const client = computerClient(useWorkbench(), environmentId);
  const result = useSharedConnectors(
    environmentKey(client.target),
    createWebConnectorTransport(client),
    botId,
  );
  const { mutate } = result.completeOAuth;
  useEffect(() => {
    const handoff = takePendingConnectorOAuthResult(environmentId);
    if (handoff) mutate({ code: handoff.code, state: handoff.state });
  }, [environmentId, mutate]);
  return result;
}
