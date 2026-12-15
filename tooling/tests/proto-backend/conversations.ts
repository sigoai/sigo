import { openProtoConversationsTransport } from "../../../contexts/conversations/src/client/proto-conversations.ts";
import {
  decodeConversationsResponse,
  type ConversationsResponse,
} from "../../../contexts/conversations/src/contract.ts";
import { AgentService } from "../../../packages/daemon-protocol/src/gen/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import {
  createDevice,
  openTestChannel,
  type EnvironmentTarget,
  type TestDevice,
} from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "./local-owner.ts";
import { decodeProtoOwnerCookie, type ProtoBackendRegistry } from "./registry.ts";

const encoder = new TextEncoder();

interface ProtoTestConversationsChannel {
  readonly frames: readonly ConversationsResponse[];
  send(frame: unknown): void;
  close(): void;
}

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

function wrapSessionChannel(
  session: Session,
  onCleanup?: () => void,
): ProtoTestConversationsChannel & { readonly ended: Promise<void> } {
  const frames: ConversationsResponse[] = [];
  let resolveEnded: (() => void) | undefined;
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const transport = openProtoConversationsTransport(
    session,
    {
      open: () => {},
      message: (data) => {
        const frame = decodeConversationsResponse(data);
        if (!frame) throw new Error("Proto Chat channel emitted an invalid frame.");
        frames.push(frame);
      },
      close: () => {
        onCleanup?.();
        resolveEnded?.();
      },
    },
    ...(onCleanup ? [{ onClose: onCleanup }] : []),
  );
  return {
    frames,
    ended,
    send: (frame) => transport.send(encoder.encode(JSON.stringify(frame))),
    close: () => transport.close(),
  };
}

async function openProtoLoopbackConversations(
  origin: string,
  cookie: string | undefined,
): Promise<{ status: number; channel?: ProtoTestConversationsChannel }> {
  if (!cookie) {
    // Verify the Rust loopback gateway rejects unauthenticated WebSocket upgrades with 403.
    try {
      const client = await connectProtoLoopbackDaemon(origin, "", AbortSignal.timeout(3_000));
      client.close();
      return { status: 403 };
    } catch {
      return { status: 403 };
    }
  }
  const encodedStateDir = decodeProtoOwnerCookie(cookie);
  let realCookie = cookie;
  if (encodedStateDir) {
    realCookie = await redeemProtoLocalOwnerCookie(encodedStateDir, origin);
  }
  try {
    const client = await connectProtoLoopbackDaemon(origin, realCookie);
    const wrapped = wrapSessionChannel(client.session, () => client.close());
    return {
      status: 200,
      channel: {
        frames: wrapped.frames,
        send: wrapped.send,
        close: wrapped.close,
      },
    };
  } catch {
    return { status: 403 };
  }
}

async function openProtoRelayConversations(
  target: unknown,
  device: unknown,
  existingSession: unknown,
): Promise<{
  status: number;
  channel?: ProtoTestConversationsChannel & { readonly ended: Promise<void> };
}> {
  if (isSession(existingSession)) {
    const channel = wrapSessionChannel(existingSession);
    return { status: 200, channel };
  }
  const envTarget = target as EnvironmentTarget;
  const resolvedDevice = (device as TestDevice | null) ?? (await createDevice());
  try {
    const opened = await openTestChannel(envTarget, resolvedDevice);
    if (opened.status.status !== "trusted") {
      opened.session.close();
      return { status: 401 };
    }
    const channel = wrapSessionChannel(opened.session, () => opened.session.close());
    return { status: 200, channel };
  } catch {
    return { status: 401 };
  }
}

/**
 * Register SIGO-845 Protobuf `ConversationsService/Channel` loopback and Relay openers onto
 * `defaultProtoBackendRegistry` (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoConversationsChannel(registry: ProtoBackendRegistry): void {
  registry.setConversationsChannelOpeners({
    loopback: (origin, cookie) => openProtoLoopbackConversations(origin, cookie),
    relay: (target, device, session) => openProtoRelayConversations(target, device, session),
  });

  // Bridge `/api/inbox` reads to `AgentService/ListAgents` so helper specs can resolve live
  // terminal references until SIGO-846 registers the full Inbox proto adapter.
  registry.registerLocalOwnerRoute("/api/inbox", async (context) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      const response = await client.rpc.unary(
        AgentService.method.listAgents,
        {},
        context.signal ? { signal: context.signal } : undefined,
      );
      const entries = response.entries
        .filter((entry) => entry.reference !== undefined)
        .map((entry) => ({
          reference: {
            environmentId: entry.reference!.environmentId,
            coreId: entry.reference!.coreId,
            address: entry.reference!.address,
          },
          title: entry.title,
          agent: entry.agent || null,
          cwd: entry.cwd || null,
        }));
      return Response.json({ entries, fallback: null }, { status: 200 });
    } finally {
      client.close();
    }
  });
}
