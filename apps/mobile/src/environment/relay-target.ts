import { type AddDeviceCodeRedemption, type ApprovalStatus } from "@sigo/access/contract";
import { createDaemonRpcSession } from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired, type ComputerUpdateProgress } from "@sigo/environment/client";
import {
  ChannelCertificateRejected,
  RelayCloseError,
  type ChannelState,
  type ChannelTopic,
  topicUpdates,
} from "@sigo/relay/channel-client";
import type { ChannelManager } from "@sigo/relay/channel-client";
import { RELAY_V2_CLOSE, type ChannelKeyCertificate } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { remoteEnvironmentKey } from "@sigo/state";
import { openProtoTerminalRecordsStream } from "@sigo/terminals/client";
import { MAX_TERMINAL_RECORDS_MESSAGE_BYTES } from "@sigo/terminals/contract";

import { mobileAccess } from "../security/access-scopes.ts";
import { EnvironmentError, type EnvironmentConnection, type RecordsTunnel } from "./connection.ts";
import { AccessRefused, ApprovalPending, type WaitingApproval } from "./join.ts";

export interface PendingApproval {
  waiting: WaitingApproval;
  status: ApprovalStatus;
  cancel(signal: AbortSignal): Promise<void>;
}

export interface Target {
  readonly service: URL;
  readonly environmentId: string;
  readonly connection: EnvironmentConnection;
  readonly lifetime: AbortSignal;
  pin?: string;
  certificate?: ChannelKeyCertificate;
  session?: string;
  credential?: { token: string; issuedAt: number };
  pending?: PendingApproval;
  updateRequired?: EnvironmentUpdateRequired;
  addDeviceCode?: AddDeviceCodeRedemption;
  restoration?: Promise<EnvironmentConnection>;
  enroll: boolean;
  trusted: boolean;
}

export function channelKey(service: URL, environmentId: string) {
  return remoteEnvironmentKey({ origin: service.origin, environmentId });
}

/** Bound both directions of a message-framed stream, and end it when its reader stops. */
function recordsTunnel(stream: Stream, maxBytes: number): RecordsTunnel {
  function checkSize(bytes: Uint8Array) {
    if (bytes.byteLength > maxBytes)
      throw new Error("Secure channel record exceeds the route limit.");
  }
  return {
    head: { status: 200 },
    body: {
      async *[Symbol.asyncIterator]() {
        try {
          for await (const bytes of stream.messages) {
            checkSize(bytes);
            yield bytes;
          }
        } finally {
          stream.reset();
        }
      },
    },
    send: (bytes) => {
      checkSize(bytes);
      return stream.send(Uint8Array.from(bytes));
    },
    close: () => stream.reset(),
  };
}

function updateRequired(error: unknown) {
  return (
    error instanceof RelayCloseError && error.code === RELAY_V2_CLOSE.environment_update_required
  );
}

export function makeTarget(
  service: URL,
  environmentId: string,
  enrollmentOnly: boolean,
  deps: {
    targets: Map<string, Target>;
    speculative: ReadonlySet<string>;
    manager: ChannelManager;
    requestUpdate(target: Target, signal: AbortSignal): AsyncIterable<ComputerUpdateProgress>;
  },
): Target {
  const { targets, speculative, manager } = deps;
  const id = channelKey(service, environmentId);
  const access = mobileAccess.lease({
    origin: service.origin,
    environmentId: enrollmentOnly ? "" : environmentId,
  });

  async function run<T>(
    signal: AbortSignal,
    operation: (active: AbortSignal) => Promise<T>,
    waitForApproval = false,
  ) {
    const approvalController = new AbortController();
    const active = AbortSignal.any([signal, access.signal, approvalController.signal]);
    active.throwIfAborted();
    if (targets.get(id) !== target) throw new EnvironmentError(503, "channel_unavailable");
    const unobserve = manager.observe(id, ({ status }) => {
      if (
        waitForApproval ||
        status !== "pending-approval" ||
        target.pending?.status.state !== "pending"
      )
        return;
      approvalController.abort(new ApprovalPending(target.pending.waiting));
    });
    try {
      return await operation(active);
    } catch (error) {
      if (error instanceof EnvironmentUpdateRequired) throw error;
      if (target.updateRequired) throw target.updateRequired;
      if (updateRequired(error)) throw new EnvironmentUpdateRequired("update_daemon");
      throw error;
    } finally {
      unobserve();
    }
  }

  /** Why calls are blocked until the user or the computer acts; a new attempt cannot clear these. */
  function blockedBy({ status, failure }: ChannelState): Error | undefined {
    if (status === "pending-approval" && target.pending?.status.state === "pending")
      return new ApprovalPending(target.pending.waiting);
    if (failure === "revoked") return new AccessRefused("device_revoked");
    if (failure === "certificate") return new ChannelCertificateRejected();
  }

  /** An outdated side also stops a subscription, though a new one retries the handshake. */
  function topicRefusal(state: ChannelState): Error | undefined {
    // While it connects, only the attempt before this one is known to have failed.
    if (target.updateRequired && state.status !== "connecting") return target.updateRequired;
    const blocked = blockedBy(state);
    if (blocked) return blocked;
    if (state.status === "update-required") return new EnvironmentUpdateRequired("update_daemon");
  }

  const topicDefinitions = new Map<
    string,
    { definition: ChannelTopic<unknown>; references: number }
  >();
  const session = createDaemonRpcSession({
    open: (options, signal) => run(signal, (active) => manager.openRawStream(id, options, active)),
    gate: {
      current: () => blockedBy(manager.state(id)),
      observe: (listener) => manager.observe(id, listener),
    },
    isGateError: (error) =>
      error instanceof AccessRefused ||
      error instanceof ApprovalPending ||
      error instanceof EnvironmentUpdateRequired ||
      error instanceof ChannelCertificateRejected,
    signal: access.signal,
  });
  const connection: EnvironmentConnection = {
    id,
    access,
    rpc: session.rpc,
    guardedRpc: session.guardedRpc,
    topic(definition, signal, seed) {
      const { key } = definition;
      const lifetime = AbortSignal.any([signal, access.signal]);
      return topicUpdates((push, fail) => {
        const entry = topicDefinitions.get(key) ?? { definition, references: 0 };
        topicDefinitions.set(key, entry);
        entry.references++;
        const offValue = manager.subscribe(id, entry.definition, push, seed);
        const offState = manager.observe(id, (state) => {
          const refusal = topicRefusal(state);
          if (refusal) fail(refusal);
        });
        return () => {
          offState();
          offValue();
          if (--entry.references === 0) topicDefinitions.delete(key);
        };
      }, lifetime);
    },
    async openRecords(signal) {
      return recordsTunnel(
        openProtoTerminalRecordsStream(session, { priority: "interactive-terminal" }, signal),
        MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
      );
    },
    async join(signal) {
      await run(signal, (active) => manager.ping(id, active));
    },
    observeLive(listener) {
      return manager.observe(id, ({ status }) => {
        if (status === "live") listener();
      });
    },
    requestUpdate: (signal) => deps.requestUpdate(target, AbortSignal.any([signal, access.signal])),
    enableEnrollment() {
      if (!target.trusted && !speculative.has(id)) target.enroll = true;
    },
    approvalStatus(waiting) {
      const pending = target.pending;
      return pending && (!waiting || pending.waiting === waiting) ? pending.status : undefined;
    },
    async cancelApproval(signal, verificationCode) {
      const pending = target.pending;
      if (
        pending?.status.state !== "pending" ||
        (verificationCode && verificationCode !== pending.waiting.code)
      )
        return;
      target.enroll = false;
      try {
        await pending.cancel(signal);
      } finally {
        pending.status = { state: "expired" };
        if (targets.get(id) === target && target.pending === pending) manager.disconnect(id);
      }
    },
  };
  const target: Target = {
    service,
    environmentId,
    connection,
    lifetime: access.signal,
    enroll: false,
    trusted: false,
  };
  access.signal.addEventListener(
    "abort",
    () => {
      if (targets.get(id) !== target) return;
      manager.disconnect(id);
      targets.delete(id);
      delete target.credential;
      delete target.pending;
      delete target.addDeviceCode;
      delete target.session;
    },
    { once: true },
  );
  return target;
}
