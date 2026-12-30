import type { WaitingApproval } from "@sigo/access/client";
import { createDaemonRpcSession, type DaemonRpcSession } from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import {
  ChannelCertificateRejected,
  markPhase,
  topicUpdates,
  type ChannelState,
  type TopicState,
} from "@sigo/relay/channel-client";
import type { DeviceKey, TopicCursor } from "@sigo/relay/contract";
import type { StreamOptions } from "@sigo/secure-channel";

import {
  channelPortOutputSchema,
  LocalOwnerRequired,
  type CarrierCredential,
  type ChannelDemand,
  type ChannelPortInput,
  type ChannelPortOutput,
  type ValueTopicTarget,
  type WorkbenchChannelScope,
} from "./channel-port.ts";
import { portForPage } from "./channel-worker-port.ts";
import { RemoteAccessRefused, type RemoteRefusal } from "./remote-refusal.ts";
import { WorkerProtoStream } from "./worker-proto-stream.ts";

type InboxState = Extract<ChannelPortOutput, { kind: "inbox" }>["state"];

export class WebApprovalPending extends Error {
  readonly review: WaitingApproval;

  constructor(review: WaitingApproval) {
    super("This device is waiting for approval.");
    this.name = "WebApprovalPending";
    this.review = review;
  }
}

/** Whether an error says why this page cannot call the Environment, rather than a lost channel. */
export function isWebGateError(error: unknown): boolean {
  return (
    error instanceof RemoteAccessRefused ||
    error instanceof LocalOwnerRequired ||
    error instanceof EnvironmentUpdateRequired ||
    error instanceof WebApprovalPending ||
    error instanceof ChannelCertificateRejected
  );
}

interface ChannelAuthority {
  readCredential?(signal: AbortSignal): Promise<CarrierCredential>;
  readGrant?(key: DeviceKey, signal: AbortSignal): Promise<string>;
  readLocalCarrier?(
    signal: AbortSignal,
  ): Promise<{ readonly port: MessagePort; readonly protocolVersion?: number | undefined }>;
  onRevoked?(): void;
}

export interface WebChannelAttachment {
  openTerminalRecords(maxMessageBytes: number): MessagePort;
  topic(
    target: ValueTopicTarget,
    signal: AbortSignal,
    seed?: { cursor: TopicCursor; value: unknown },
  ): AsyncIterable<TopicState<unknown>>;
  followInbox(listener: (state: InboxState, access: ChannelState) => void): () => void;
  /** The channel's state now, and every change until the returned function runs. */
  followStatus(listener: (state: ChannelState) => void): () => void;
  approvalStatus(): {
    review?: WaitingApproval | undefined;
    refusal?: RemoteRefusal | undefined;
    state: ChannelState;
  };
  cancelApproval(signal: AbortSignal): Promise<void>;
  /** Gated Protobuf session over the shared channel Worker; close it to end its streams. */
  protoSession(): DaemonRpcSession;
  probe(): void;
  demand?(value: ChannelDemand): void;
  detach(): void;
  retire(): void;
}

export function attachWebChannel(
  scope: WorkbenchChannelScope,
  authority: ChannelAuthority,
  desktop: boolean,
  demand?: ChannelDemand,
): WebChannelAttachment {
  const port = portForPage(desktop);
  const id = crypto.randomUUID();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const inboxListeners = new Set<(state: InboxState, access: ChannelState) => void>();
  const statusListeners = new Set<(state: ChannelState) => void>();
  const topicListeners = new Map<string, (state: TopicState<unknown>) => void>();
  const gateListeners = new Set<(error: Error) => void>();
  const topicFailures = new Set<(error: Error) => void>();
  let channelState: ChannelState = { status: "connecting" };
  let inbox: InboxState = { live: false };
  let review: WaitingApproval | undefined;
  let refusal: RemoteRefusal | undefined;
  const cancelReplies = new Map<string, (ok: boolean) => void>();

  function send(command: ChannelPortInput, ports: MessagePort[] = []) {
    if (!signal.aborted) port.postMessage(command, ports);
    else for (const peer of ports) peer.close();
  }

  function probe() {
    send({ kind: "probe", id });
  }

  function detach() {
    send({ kind: "detach", id });
    lifetime.abort();
  }

  function gate(): Error | undefined {
    if (refusal) return new RemoteAccessRefused(refusal);
    if (channelState.failure === "revoked") return new RemoteAccessRefused("device_revoked");
    if (channelState.failure === "owner-required") return new LocalOwnerRequired();
    if (channelState.failure === "certificate") return new ChannelCertificateRejected();
    if (channelState.status === "update-required")
      return new EnvironmentUpdateRequired("update_daemon");
    if (review) return new WebApprovalPending(review);
  }

  function operationFailure(code: string | undefined, message: string): Error {
    const denied = gate();
    if (denied) return denied;
    if (code === "revoked") return new RemoteAccessRefused("device_revoked");
    if (code === "update-required") return new EnvironmentUpdateRequired("update_daemon");
    if (code === "local-owner-required") return new LocalOwnerRequired();
    return new Error(message);
  }

  function topicGate(error = gate()): Error | undefined {
    return (
      error ??
      (channelState.failure === "unreachable" ? new Error("The Computer is offline.") : undefined)
    );
  }

  function updateGate() {
    const error = gate();
    if (error) for (const listener of gateListeners) listener(error);
    const topicError = topicGate(error);
    if (topicError) for (const listener of topicFailures) listener(topicError);
  }

  function publishInbox() {
    for (const listener of inboxListeners) listener(inbox, channelState);
  }

  port.addEventListener(
    "message",
    (event: MessageEvent<unknown>) => {
      const decoded = channelPortOutputSchema.safeParse(event.data);
      if (!decoded.success || decoded.data.id !== id || signal.aborted) return;
      const message = decoded.data;
      if (message.kind === "credentials") {
        void authority.readCredential?.(signal).then(
          (credential) => send({ kind: "credentials", id, request: message.request, credential }),
          (error: unknown) =>
            send({
              kind: "credentials",
              id,
              request: message.request,
              ...(error instanceof RemoteAccessRefused && { refusal: error.reason }),
            }),
        );
      } else if (message.kind === "grant") {
        void authority.readGrant?.(message.key, signal).then(
          (grant) => send({ kind: "grant", id, request: message.request, grant }),
          () => send({ kind: "grant", id, request: message.request }),
        );
      } else if (message.kind === "local-carrier") {
        const request = message.request;
        void authority.readLocalCarrier?.(signal).then(
          (link) => {
            send({ kind: "local-carrier", id, request }, [link.port]);
          },
          () => send({ kind: "local-carrier", id, request }),
        );
      } else if (message.kind === "phase") {
        if (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1")
          markPhase(scope.environmentId, message.phase, message.at - performance.timeOrigin);
      } else if (message.kind === "approval-canceled") {
        cancelReplies.get(message.request)?.(message.ok);
      } else if (message.kind === "approval") {
        review = message.review;
        refusal = message.refusal;
        updateGate();
      } else if (message.kind === "status") {
        const { status, failure } = message.state;
        channelState = { status, ...(failure && { failure }) };
        updateGate();
        publishInbox();
        for (const listener of statusListeners) listener(channelState);
        if (failure === "revoked") authority.onRevoked?.();
      } else if (message.kind === "topic-state") {
        const { value, cursor, live, unavailable } = message.state;
        topicListeners.get(message.request)?.({
          ...(value !== undefined && { value }),
          ...(cursor && { cursor }),
          live,
          ...(unavailable && { unavailable }),
        });
      } else {
        inbox = message.state;
        publishInbox();
      }
    },
    { signal },
  );
  window.addEventListener("online", probe, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      send({ kind: "visibility", id, visible: !document.hidden });
      if (!document.hidden) probe();
    },
    { signal },
  );
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) detach();
    },
    { signal },
  );
  send({ kind: "attach", id, scope, visible: !document.hidden, ...(demand && { demand }) });

  function openTerminalRecords(maxMessageBytes: number): MessagePort {
    signal.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    send({ kind: "terminal-records", id, maxMessageBytes }, [port2]);
    return port1;
  }

  function protoStreamPort(options: StreamOptions): MessagePort {
    signal.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    send(
      {
        kind: "proto-stream",
        id,
        priority: options.priority,
        ...(options.compressible !== undefined && { compressible: options.compressible }),
        ...(options.metadata !== undefined && { metadata: Array.from(options.metadata) }),
      },
      [port2],
    );
    return port1;
  }

  return {
    openTerminalRecords,
    topic(target, requestedSignal, seed) {
      const active = AbortSignal.any([signal, requestedSignal]);
      return topicUpdates((push, fail) => {
        const request = crypto.randomUUID();
        topicListeners.set(request, push);
        topicFailures.add(fail);
        const denied = topicGate();
        if (denied) fail(denied);
        else send({ kind: "topic-open", id, request, target, ...(seed && { seed }) });
        return () => {
          topicListeners.delete(request);
          topicFailures.delete(fail);
          send({ kind: "topic-close", id, request });
        };
      }, active);
    },
    followInbox(listener) {
      inboxListeners.add(listener);
      listener(inbox, channelState);
      return () => inboxListeners.delete(listener);
    },
    followStatus(listener) {
      statusListeners.add(listener);
      listener(channelState);
      return () => statusListeners.delete(listener);
    },
    approvalStatus: () => ({ review, refusal, state: channelState }),
    cancelApproval(callSignal) {
      if (!review) return Promise.resolve();
      const active = AbortSignal.any([signal, callSignal]);
      active.throwIfAborted();
      const request = crypto.randomUUID();
      return new Promise<void>((resolve, reject) => {
        const finish = (ok: boolean) => {
          cancelReplies.delete(request);
          active.removeEventListener("abort", abort);
          if (ok) resolve();
          else reject(active.reason ?? new Error("Could not cancel the approval request."));
        };
        const abort = () => finish(false);
        cancelReplies.set(request, finish);
        active.addEventListener("abort", abort, { once: true });
        send({ kind: "cancel-approval", id, request });
      });
    },
    protoSession: () =>
      createDaemonRpcSession({
        open: (options) =>
          new WorkerProtoStream(
            protoStreamPort(options),
            options,
            operationFailure,
            isWebGateError,
          ),
        gate: {
          current: gate,
          observe(listener) {
            gateListeners.add(listener);
            return () => gateListeners.delete(listener);
          },
        },
        isGateError: isWebGateError,
        signal,
      }),
    probe,
    demand: (next) => send({ kind: "demand", id, demand: next }),
    detach,
    retire() {
      send({ kind: "retire", id });
      lifetime.abort();
    },
  };
}
