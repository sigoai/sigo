import { AccessRefused, type WaitingApproval } from "@sigo/access/client";
import {
  createLocalPortChannelCarrier,
  createLoopbackChannelCarrier,
  openLocalChannel,
  RelayCloseError,
} from "@sigo/relay/channel-client";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  createCertifiedChannelConnector,
  openRelayCarrier,
  type ChannelManagerOptions,
  type RelayPhase,
} from "@sigo/relay/channel-client";
import { LOCAL_CHANNEL_PATH, RELAY_V2_CLOSE } from "@sigo/relay/contract";
import type { DeviceKey, TopicCursor } from "@sigo/relay/contract";
import type { TerminalInbox } from "@sigo/terminals/contract";

import { LocalOwnerRequired } from "./channel-port.ts";
import {
  channelAccountId,
  type CarrierCredential,
  type ChannelDemand,
  type ChannelPort,
  type ChannelPortInput,
  type ChannelPortOutput,
  type ChannelScope,
  type WorkbenchChannelScope,
} from "./channel-port.ts";
import {
  channelDeviceSigner,
  deviceKeyScope,
  devicePublicKey,
  getOrCreateDeviceKey,
  loadDeviceKey,
} from "./device-key.ts";
import { RemoteAccessRefused, type RemoteRefusal } from "./remote-refusal.ts";

type OwnerReply = Extract<ChannelPortInput, { kind: "credentials" | "grant" | "local-carrier" }>;

export interface Attachment {
  readonly id: string;
  readonly port: ChannelPort;
  readonly binding: Binding;
  readonly lifetime: AbortController;
  readonly topics: Map<string, OwnerTopic>;
  demand: ChannelDemand;
  activity: AbortController;
  hiddenTimer?: ReturnType<typeof setTimeout> | undefined;
  inbox?: (() => void) | undefined;
  inboxSeed?: { cursor: TopicCursor; value: TerminalInbox } | undefined;
  observe?: (() => void) | undefined;
  readonly pending: Map<string, (reply?: OwnerReply, port?: MessagePort) => void>;
}

export interface OwnerTopic {
  readonly light: boolean;
  start(): () => void;
  stop?: (() => void) | undefined;
}

export interface Binding {
  readonly key: string;
  readonly scope: WorkbenchChannelScope;
  readonly owners: Set<Attachment>;
  readonly connect: ChannelManagerOptions["connect"];
  warm: boolean;
  idle?: ReturnType<typeof setTimeout> | undefined;
  review?: WaitingApproval | undefined;
  refusal?: RemoteRefusal | undefined;
  cancelApproval?: ((signal: AbortSignal) => Promise<void>) | undefined;
}

export const IDLE_MS = 2_000;
export const HIDDEN_MS = 5 * 60_000;
export const noOp = () => {};

export function foreground(owner: Attachment) {
  return (owner.demand === "current" || owner.demand === "call") && !owner.activity.signal.aborted;
}

/** Only a person who has the computer in front may cause an approval request (ADR-0098). */
export function mayAsk(owner: Attachment) {
  return owner.demand === "current" && foreground(owner);
}

export function hasForeground(binding: Binding) {
  return [...binding.owners].some(foreground);
}

/**
 * Whether light subscriptions of this attachment run: it is in front, its computer is warm, or it
 * follows the Inbox while another attachment has the computer in front.
 */
export function follows(owner: Attachment) {
  const { binding } = owner;
  return (
    foreground(owner) ||
    (owner.demand !== "idle" &&
      !owner.activity.signal.aborted &&
      (binding.warm || (owner.demand === "inbox" && hasForeground(binding))))
  );
}

/** In the background a call never connects a computer; it runs only on a channel that is live. */
export function servesCalls(
  owner: Attachment,
  bindings: ReadonlyMap<string, Binding>,
  live: boolean,
) {
  const open = bindings.get(owner.binding.key) === owner.binding;
  return open && (foreground(owner) || (live && follows(owner)));
}

/** The seat that a demand takes among the connected computers. */
export function seatOf(demand: Exclude<ChannelDemand, "idle">) {
  if (demand === "call") return "current";
  return demand === "inbox" ? "standing" : demand;
}

export function syncTopics(owner: Attachment) {
  for (const topic of owner.topics.values()) {
    if (foreground(owner) || (topic.light && follows(owner))) topic.stop ??= topic.start();
    else {
      topic.stop?.();
      topic.stop = undefined;
    }
  }
}

export function scopeKey(scope: WorkbenchChannelScope) {
  return "type" in scope
    ? JSON.stringify(["local", scope.origin, scope.environmentId])
    : JSON.stringify([scope.service, scope.accountId, scope.environmentId]);
}

export function send(port: ChannelPort, output: ChannelPortOutput) {
  port.postMessage(output);
}

type OwnerQuery = { kind: "credentials" | "local-carrier" } | { kind: "grant"; key: DeviceKey };

export function requestOwner(owner: Attachment, query: OwnerQuery, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<{ reply: OwnerReply; port?: MessagePort }>((resolve, reject) => {
    const request = crypto.randomUUID();
    const finish = (reply?: OwnerReply, port?: MessagePort) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      owner.pending.delete(request);
      if (reply?.kind === query.kind) resolve({ reply, ...(port && { port }) });
      else {
        port?.close();
        reject(new Error("This attachment did not provide channel material."));
      }
    };
    const cancel = () => finish();
    const timeout = setTimeout(cancel, query.kind === "local-carrier" ? 21_000 : 6_000);
    owner.pending.set(request, finish);
    signal.addEventListener("abort", cancel, { once: true });
    if (query.kind === "grant") send(owner.port, { ...query, id: owner.id, request });
    else send(owner.port, { kind: query.kind, id: owner.id, request });
  });
}

export async function readCredential(binding: Binding, scope: ChannelScope, signal: AbortSignal) {
  const credential = await Promise.any(
    [...binding.owners]
      .filter((owner) => !owner.activity.signal.aborted)
      .map(async (owner) => {
        const { reply } = await requestOwner(owner, { kind: "credentials" }, signal);
        if (reply.kind === "credentials" && reply.refusal)
          throw new RemoteAccessRefused(reply.refusal);
        if (
          reply.kind === "credentials" &&
          reply.credential &&
          channelAccountId(reply.credential.token, scope.service) === scope.accountId
        )
          return reply.credential;
        throw new Error("The attachment did not provide a credential in scope.");
      }),
  ).catch((error: unknown) => {
    if (error instanceof AggregateError) {
      const refusal = error.errors.find((reason: unknown) => reason instanceof RemoteAccessRefused);
      if (refusal instanceof RemoteAccessRefused) approval(binding, undefined, refusal.reason);
    }
    throw error;
  });
  signal.throwIfAborted();
  return credential;
}

/** All tabs share the outcome of this review. A failure leaves it retryable. */
export function bindApprovalCancellation(
  binding: Binding,
  cancel: (signal: AbortSignal) => Promise<void>,
  onCanceled: () => void,
): void {
  let inFlight: Promise<void> | undefined;
  const cancelReview = (signal: AbortSignal) => {
    inFlight ??= cancel(signal)
      .then(() => {
        if (binding.cancelApproval !== cancelReview) return;
        binding.cancelApproval = undefined;
        approval(binding);
        onCanceled();
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  };
  binding.cancelApproval = cancelReview;
}

export function approval(binding: Binding, review?: WaitingApproval, refusal?: RemoteRefusal) {
  binding.review = review;
  binding.refusal = refusal;
  for (const owner of binding.owners) notifyApproval(owner);
}

export function notifyApproval(owner: Attachment) {
  const { review, refusal } = owner.binding;
  send(owner.port, {
    kind: "approval",
    id: owner.id,
    ...(review && { review }),
    ...(refusal && { refusal }),
  });
}

interface Enrollment {
  allowed(): boolean;
  issueGrant(key: DeviceKey, signal: AbortSignal): Promise<string>;
  pending(review: WaitingApproval, cancel: (signal: AbortSignal) => Promise<void>): void;
  review(review?: WaitingApproval, refusal?: RemoteRefusal): void;
}

export type ScopeConnect = (
  scope: ChannelScope,
  read: (signal: AbortSignal) => Promise<CarrierCredential>,
  mark: (phase: RelayPhase) => void,
  enrollment: Enrollment,
) => ChannelManagerOptions["connect"];

export const connectRelay: ScopeConnect = (scope, read, mark, enrollment) => {
  const keyScope = deviceKeyScope(scope.service, scope.environmentId);
  let connector: ReturnType<typeof createCertifiedChannelConnector> | undefined;
  let configuredCertificate: ChannelScope["certificate"];
  let configuredForForeground = false;
  let credential: CarrierCredential;
  let newDevice = false;
  let refused = false;
  let denial: RemoteRefusal | undefined;
  let submitted = false;

  return async (_id, early, signal) => {
    if (refused) throw new ChannelPendingTrust();
    credential = await read(signal);
    // Being offline says nothing about trust: it is tried again, and nobody is asked meanwhile.
    if (credential.online === false && !enrollment.allowed())
      throw new Error("The Computer is offline.");
    const certificate = credential.certificate ?? scope.certificate;
    function carrier(active: AbortSignal) {
      const connection = openRelayCarrier(
        new URL(credential.relay),
        scope.environmentId,
        credential.token,
        active,
      );
      void connection.paired.then(
        () => mark("carrier-connected"),
        () => {},
      );
      return connection;
    }
    if (!certificate || certificate.notAfter <= Date.now()) {
      // An expired certificate says nothing about trust. The directory renews it, so this is tried again.
      if (!enrollment.allowed())
        throw new Error("The Environment channel certificate is not available yet.");
      // The Relay can identify an active legacy Host before Noise, independently of a missing directory certificate.
      const probe = carrier(signal);
      try {
        await probe.paired;
        throw new Error("The Environment channel certificate is not available yet.");
      } finally {
        probe.carrier.close();
      }
    }

    async function configure(allowGrant: boolean) {
      if (!certificate) throw new ChannelCertificateRejected();
      const existing = await loadDeviceKey(keyScope);
      if (!existing && !enrollment.allowed()) throw new ChannelPendingTrust();
      const keys = existing ?? (await getOrCreateDeviceKey(keyScope));
      const device = await channelDeviceSigner(keys);
      const key = await devicePublicKey(keys);
      signal.throwIfAborted();
      newDevice = allowGrant || !existing;
      configuredCertificate = certificate;
      configuredForForeground = enrollment.allowed();
      connector = createCertifiedChannelConnector({
        ...scope,
        certificate,
        device,
        carrier: (active) => carrier(active).carrier,
        ...(newDevice && {
          enrollment: async (active) => {
            const grantOptions = {
              key,
              pin: scope.identityPin,
              sha256: async (bytes: Uint8Array) =>
                new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
              issueGrant(publicKey: DeviceKey, grantSignal?: AbortSignal) {
                if (!enrollment.allowed()) throw new ChannelPendingTrust();
                return enrollment.issueGrant(publicKey, grantSignal ?? active);
              },
              ...(scope.label && { label: scope.label }),
              pending(review: WaitingApproval, cancel: (signal: AbortSignal) => Promise<void>) {
                submitted = true;
                enrollment.pending(review, cancel);
              },
              approvalChanged(status: { state: string }) {
                if (status.state === "denied") denial = "approval_denied";
              },
            };
            const { beginGrantEnrollment } = await import("@sigo/environment/device-enrollment");
            return beginGrantEnrollment(grantOptions, active);
          },
        }),
      });
      return connector;
    }

    let open =
      connector &&
      configuredForForeground === enrollment.allowed() &&
      configuredCertificate?.signature === certificate.signature
        ? connector
        : await configure(false);
    try {
      let connected;
      try {
        connected = await open(early, signal);
      } catch (error) {
        if (
          !(error instanceof ChannelPendingTrust) ||
          newDevice ||
          submitted ||
          !enrollment.allowed()
        )
          throw error;
        open = await configure(true);
        connected = await open(undefined, signal);
      }
      if (!connected.approval) {
        return connected;
      }
      const waiting = connected.approval.then(
        () => enrollment.review(),
        (error: unknown) => {
          if (error instanceof AccessRefused && denial && !signal.aborted) {
            refused = true;
            enrollment.review(undefined, denial);
          } else {
            // The request expired or its connection dropped, and its grant is spent. The next attempt
            // enters if the computer approved meanwhile, or asks again with a fresh handshake.
            submitted = false;
            connector = undefined;
            enrollment.review();
          }
          throw error;
        },
      );
      void waiting.catch(() => {});
      return { ...connected, earlyAccepted: false, approval: waiting };
    } catch (error) {
      if (error instanceof AccessRefused) {
        refused = true;
        enrollment.review(undefined, "grant_rejected");
      }
      throw error;
    }
  };
};

/** All ports on this Worker share one manager entry per Local owner or Account Environment. */

export function localConnect(
  binding: Binding,
  scope: Extract<WorkbenchChannelScope, { type: "local" }>,
): ChannelManagerOptions["connect"] {
  return async (_id, _intent, signal) => {
    if (!scope.desktop) {
      const origin = new URL(scope.origin);
      try {
        return await openLocalChannel(createLoopbackChannelCarrier(origin, signal));
      } catch (error) {
        signal.throwIfAborted();
        // WebSocket hides failed upgrade status. Check the same owner endpoint only after failure.
        const response = await fetch(new URL(LOCAL_CHANNEL_PATH, origin), {
          method: "POST",
          credentials: "same-origin",
          signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
        });
        await response.body?.cancel();
        if (response.status === 403) throw new LocalOwnerRequired();
        if (response.status === 404)
          throw new RelayCloseError(
            RELAY_V2_CLOSE.environment_update_required,
            "environment_update_required",
          );
        throw error;
      }
    }
    const owner = binding.owners.values().next().value;
    if (!owner) throw new Error("Missing Local owner attachment.");
    const { port } = await requestOwner(owner, { kind: "local-carrier" }, signal);
    if (port) {
      return {
        ...(await openLocalChannel(createLocalPortChannelCarrier(port, signal))),
        heartbeat: false,
      };
    }
    throw new Error("The Local owner carrier is unavailable.");
  };
}
