import { openProtoConversationsTransport } from "../../../contexts/conversations/src/client/proto-conversations.ts";
import {
  decodeConversationsResponse,
  type ConversationsResponse,
} from "../../../contexts/conversations/src/contract.ts";
import { inboxReplyRequestSchema } from "../../../contexts/terminals/src/contract.ts";
import {
  AgentService,
  AgentState,
  ReplyInputKind,
} from "../../../packages/daemon-protocol/src/gen/index.ts";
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

function decodeProtoAgentState(state: number): string | null {
  switch (state) {
    case AgentState.IDLE:
      return "idle";
    case AgentState.WORKING:
      return "working";
    case AgentState.DONE:
      return "done";
    case AgentState.BLOCKED:
      return "blocked";
    case AgentState.ERROR:
      return "error";
    default:
      return null;
  }
}

/**
 * Register SIGO-845/SIGO-860 Protobuf `ConversationsService/Channel` loopback and Relay openers
 * plus Local owner `/api/inbox/reply` (`AgentService/ReplyAgent`) onto `defaultProtoBackendRegistry`
 * (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoConversationsChannel(registry: ProtoBackendRegistry): void {
  registry.setConversationsChannelOpeners({
    loopback: (origin, cookie) => openProtoLoopbackConversations(origin, cookie),
    relay: (target, device, session) => openProtoRelayConversations(target, device, session),
  });

  registry.registerLocalOwnerRoute("/api/inbox/reply", async (context, body) => {
    const parsed = inboxReplyRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const { request, input } = parsed.data;
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      const reply = await client.rpc.unary(
        AgentService.method.replyAgent,
        {
          request: {
            reference: {
              environmentId: request.reference.environmentId,
              coreId: request.reference.coreId,
              address: request.reference.address,
            },
            createdAt: request.createdAt,
            turn: request.turn,
            blockedAt: request.blockedAt,
          },
          inputKind: input.kind === "key" ? ReplyInputKind.KEY : ReplyInputKind.TEXT,
          inputValue: input.kind === "key" ? input.key : input.text,
        },
        ...(context.signal ? [{ signal: context.signal }] : []),
      );
      if (reply.errorCode === "outcome_unknown") {
        return Response.json({ error: "outcome_unknown", outcomeUnknown: true }, { status: 504 });
      }
      if (reply.errorCode) {
        return Response.json({ error: reply.errorCode }, { status: 400 });
      }
      const agent = reply.agent
        ? {
            state: decodeProtoAgentState(reply.agent.state),
            title: reply.agent.title,
            since: reply.agent.hasSince ? reply.agent.since : null,
          }
        : null;
      return Response.json(
        reply.status === "sent"
          ? { status: "sent", agent }
          : { status: reply.status || "handled", agent, handler: null },
        { status: 200 },
      );
    } finally {
      client.close();
    }
  });
}
