import { openConversationsChannel } from "../../../contexts/conversations/src/client/conversations-channel.ts";
import type { ConversationsChannelRequest } from "../../../contexts/conversations/src/client/conversations-client-types.ts";
import type { ConversationsResponse } from "../../../contexts/conversations/src/contract.ts";
import { createDaemonRpcClient } from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import {
  createDevice,
  openTestChannel,
  type EnvironmentTarget,
  type TestDevice,
} from "../environment-client.ts";
import { callProtoInboxUnaryAsResponse } from "./inbox.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "./local-owner.ts";
import { decodeProtoOwnerCookie, type ProtoBackendRegistry } from "./registry.ts";

interface ProtoTestConversationsChannel {
  readonly frames: readonly ConversationsResponse[];
  send(request: ConversationsChannelRequest): void;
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
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const channel = openConversationsChannel(rpc, {
    message: (response) => {
      frames.push(response);
    },
    close: () => {
      rpc.dispose();
      onCleanup?.();
      resolveEnded?.();
    },
  });
  return { frames, ended, send: channel.send, close: channel.close };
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
 * Register SIGO-845/SIGO-860 Protobuf `ConversationsService/Channel` loopback and Relay openers
 * plus Local owner `/api/inbox/reply` (`InboxService/ReplyInbox`) onto `defaultProtoBackendRegistry`
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoConversationsChannel(registry: ProtoBackendRegistry): void {
  registry.setConversationsChannelOpeners({
    loopback: (origin, cookie) => openProtoLoopbackConversations(origin, cookie),
    relay: (target, device, session) => openProtoRelayConversations(target, device, session),
  });

  registry.registerLocalOwnerRoute("/api/inbox/reply", async (context, body) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      return await callProtoInboxUnaryAsResponse(
        client.session,
        "/api/inbox/reply",
        body,
        context.signal,
      );
    } finally {
      client.close();
    }
  });
}
