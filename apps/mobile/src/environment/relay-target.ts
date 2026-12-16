import { type ApprovalStatus, type ChannelTicket } from "@sigo/access/contract";
import {
  CONVERSATIONS_CHANNEL_PATH,
  MAX_CONVERSATIONS_MESSAGE_BYTES,
} from "@sigo/conversations/contract";
import { createDaemonRpcSession } from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import { FILES_CHANNEL_PATH, MAX_FILES_FRAME_BYTES } from "@sigo/files/contract";
import { INBOX_PATHS } from "@sigo/notifications/contract";
import {
  ChannelCertificateRejected,
  RelayCloseError,
  type ChannelTopic,
  topicUpdates,
  valueTopic,
} from "@sigo/relay/channel-client";
import type { ChannelManager } from "@sigo/relay/channel-client";
import {
  CHANNEL_PING_PATH,
  RELAY_V2_CLOSE,
  type ChannelKeyCertificate,
} from "@sigo/relay/contract";
import { remoteEnvironmentKey } from "@sigo/state";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";

import { mobileAccess } from "../security/access-scopes.ts";
import {
  EnvironmentError,
  type EnvironmentConnection,
  type RpcEnvironmentConnection,
  type StreamChannel,
} from "./connection.ts";
import { AccessRefused, ApprovalPending, type WaitingApproval } from "./join.ts";
export const lightEnvironment = valueTopic(ENVIRONMENT_STREAM_PATH, {});
const routes = {
  terminal: {
    path: TERMINAL_RECORDS_PATH,
    maxBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
    priority: "interactive-terminal",
  },
  conversations: {
    path: CONVERSATIONS_CHANNEL_PATH,
    maxBytes: MAX_CONVERSATIONS_MESSAGE_BYTES,
    priority: "metadata",
  },
  files: { path: FILES_CHANNEL_PATH, maxBytes: MAX_FILES_FRAME_BYTES, priority: "bulk" },
} as const satisfies Record<StreamChannel, { path: string; maxBytes: number; priority: string }>;

export interface PendingApproval {
  waiting: WaitingApproval;
  status: ApprovalStatus;
  cancel(signal: AbortSignal): Promise<void>;
}

export interface Target {
  readonly service: URL;
  readonly environmentId: string;
  readonly connection: RpcEnvironmentConnection;
  readonly lifetime: AbortSignal;
  pin?: string;
  certificate?: ChannelKeyCertificate;
  session?: string;
  credential?: { token: string; issuedAt: number };
  pending?: PendingApproval;
  updateRequired?: EnvironmentUpdateRequired;
  ticket?: ChannelTicket;
  restoration?: Promise<EnvironmentConnection>;
  enroll: boolean;
  trusted: boolean;
}

export function channelKey(service: URL, environmentId: string) {
  return remoteEnvironmentKey({ origin: service.origin, environmentId });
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
  deps: { targets: Map<string, Target>; speculative: ReadonlySet<string>; manager: ChannelManager },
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

  const topicDefinitions = new Map<
    string,
    { definition: ChannelTopic<unknown>; references: number }
  >();
  const session = createDaemonRpcSession({
    open: (options, signal) => run(signal, (active) => manager.openRawStream(id, options, active)),
    isGateError: (error) =>
      error instanceof AccessRefused ||
      error instanceof ApprovalPending ||
      error instanceof EnvironmentUpdateRequired ||
      error instanceof ChannelCertificateRejected,
    signal: access.signal,
  });
  const connection: RpcEnvironmentConnection = {
    id,
    access,
    rpc: session.rpc,
    async post(path, body, signal, beforeSend) {
      const lifetime = new AbortController();
      const scope = AbortSignal.any([signal, lifetime.signal]);
      const metadata =
        path === ENVIRONMENT_STREAM_PATH ||
        path === INBOX_PATHS.stream ||
        path === INBOX_DISPLAY_SUBSCRIPTION_PATH ||
        path === "/api/layout/watch" ||
        (path === "/api/terminal/previews" && !!body && "subscription" in body);
      const response = await run(scope, (active) =>
        manager.openRequest(id, path, body, {
          signal: active,
          priority: metadata ? "metadata" : "control",
          compressible: true,
          ...(beforeSend && { beforeSend }),
        }),
      );
      return {
        status: response.head.status,
        async *chunks() {
          yield* response.body;
        },
        async discard() {
          lifetime.abort();
        },
      };
    },
    topic(path, parameters, signal, seed) {
      const definition =
        path === ENVIRONMENT_STREAM_PATH && Object.keys(parameters).length === 0
          ? lightEnvironment
          : valueTopic(path, parameters);
      const key = definition.key ?? path;
      const lifetime = access?.signal ? AbortSignal.any([signal, access.signal]) : signal;
      return topicUpdates((push, fail) => {
        const entry = topicDefinitions.get(key) ?? { definition, references: 0 };
        topicDefinitions.set(key, entry);
        entry.references++;
        const offValue = manager.subscribe(id, entry.definition, push, seed);
        const offState = manager.observe(id, ({ status, failure }) => {
          if (target.updateRequired) fail(target.updateRequired);
          else if (status === "pending-approval" && target.pending?.status.state === "pending")
            fail(new ApprovalPending(target.pending.waiting));
          else if (failure === "revoked") fail(new AccessRefused("device_revoked"));
          else if (status === "update-required")
            fail(new EnvironmentUpdateRequired("update_daemon"));
          else if (failure === "certificate") fail(new ChannelCertificateRejected());
        });
        return () => {
          offState();
          offValue();
          if (--entry.references === 0) topicDefinitions.delete(key);
        };
      }, lifetime);
    },
    async openRecords(signal, channel = "terminal") {
      const { path, priority, maxBytes } = routes[channel];
      return run(signal, async (active) => {
        const { stream, opened: response } = await manager.openUpgrade(
          id,
          path,
          {
            priority,
            compressible: channel !== "terminal",
          },
          active,
        );
        return {
          head: response.head,
          body: {
            async *[Symbol.asyncIterator]() {
              try {
                for await (const bytes of response.body) {
                  if (bytes.byteLength > maxBytes)
                    throw new Error("Secure channel record exceeds the route limit.");
                  yield bytes;
                }
              } finally {
                stream.reset();
              }
            },
          },
          send: (bytes: Uint8Array) => {
            if (bytes.byteLength > maxBytes)
              throw new Error("Secure channel record exceeds the route limit.");
            return stream.send(Uint8Array.from(bytes));
          },
          close: () => stream.reset(),
        };
      });
    },
    async join(signal) {
      await run(signal, (active) => manager.request(id, CHANNEL_PING_PATH, {}, { signal: active }));
    },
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
        if (targets.get(id) === target) manager.disconnect(id);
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
      delete target.ticket;
      delete target.session;
    },
    { once: true },
  );
  return target;
}
