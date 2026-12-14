import { beginChannelGrant } from "@sigo/access/channel-client";
import { AccessRefused, type WaitingApproval } from "@sigo/access/client";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelPrewarm,
  createChannelManager,
  createCertifiedChannelConnector,
  createLocalPortChannelCarrier,
  createLoopbackChannelCarrier,
  openLocalChannel,
  openRelayCarrier,
  RelayCloseError,
  type ChannelManagerOptions,
  type ChannelTopic,
  type PrewarmIntent,
  type TopicState,
  valueTopic,
  type RelayPhase,
} from "@sigo/relay/channel-client";
import type { DeviceKey, TopicCursor } from "@sigo/relay/contract";
import { LOCAL_CHANNEL_PATH, RELAY_V2_CLOSE } from "@sigo/relay/contract";
import { inboxChannelTopic } from "@sigo/terminals/client";
import type { TerminalInbox } from "@sigo/terminals/contract";

import { serveChannelOperation } from "./channel-operation.ts";
import {
  channelAccountId,
  channelPortInputSchema,
  channelPortPhaseSchema,
  LocalOwnerRequired,
  type CarrierCredential,
  type ChannelPort,
  type ChannelPortInput,
  type ChannelPortOutput,
  type ChannelScope,
  type WorkbenchChannelScope,
} from "./channel-port.ts";
import {
  channelDeviceSigner,
  devicePublicKey,
  getOrCreateDeviceKey,
  loadDeviceKey,
} from "./device-key.ts";
import { RemoteAccessRefused, type RemoteRefusal } from "./remote-refusal.ts";

type OwnerReply = Extract<ChannelPortInput, { kind: "credentials" | "grant" | "local-carrier" }>;

interface Attachment {
  readonly id: string;
  readonly port: ChannelPort;
  readonly binding: Binding;
  readonly lifetime: AbortController;
  readonly topics: Map<string, OwnerTopic>;
  demand: PrewarmIntent | "current";
  activity: AbortController;
  hiddenTimer?: ReturnType<typeof setTimeout> | undefined;
  inbox?: (() => void) | undefined;
  inboxSeed?: { cursor: TopicCursor; value: TerminalInbox } | undefined;
  observe?: (() => void) | undefined;
  readonly pending: Map<string, (reply?: OwnerReply, port?: MessagePort) => void>;
}

interface OwnerTopic {
  readonly light: boolean;
  start(): () => void;
  stop?: (() => void) | undefined;
}

interface Binding {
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

const IDLE_MS = 2_000;
const HIDDEN_MS = 5 * 60_000;
const noOp = () => {};

function foreground(owner: Attachment) {
  return owner.demand === "current" && !owner.activity.signal.aborted;
}

function hasForeground(binding: Binding) {
  return [...binding.owners].some(foreground);
}

function syncTopics(owner: Attachment) {
  for (const topic of owner.topics.values()) {
    if (foreground(owner) || (topic.light && owner.binding.warm && !owner.activity.signal.aborted))
      topic.stop ??= topic.start();
    else {
      topic.stop?.();
      topic.stop = undefined;
    }
  }
}

function scopeKey(scope: WorkbenchChannelScope) {
  return "type" in scope
    ? JSON.stringify(["local", scope.origin, scope.environmentId])
    : JSON.stringify([scope.service, scope.accountId, scope.environmentId]);
}

function send(port: ChannelPort, output: ChannelPortOutput) {
  port.postMessage(output);
}

type OwnerQuery = { kind: "credentials" | "local-carrier" } | { kind: "grant"; key: DeviceKey };

function requestOwner(owner: Attachment, query: OwnerQuery, signal: AbortSignal) {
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

async function readCredential(binding: Binding, scope: ChannelScope, signal: AbortSignal) {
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

function approval(binding: Binding, review?: WaitingApproval, refusal?: RemoteRefusal) {
  binding.review = review;
  binding.refusal = refusal;
  for (const owner of binding.owners) notifyApproval(owner);
}

function notifyApproval(owner: Attachment) {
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

type ScopeConnect = (
  scope: ChannelScope,
  read: (signal: AbortSignal) => Promise<CarrierCredential>,
  mark: (phase: RelayPhase) => void,
  enrollment: Enrollment,
) => ChannelManagerOptions["connect"];

const connectRelay: ScopeConnect = (scope, read, mark, enrollment) => {
  const keyScope = `device:${scope.service}:${scope.environmentId}`;
  let connector: ReturnType<typeof createCertifiedChannelConnector> | undefined;
  let configuredCertificate: ChannelScope["certificate"];
  let configuredForForeground = false;
  let credential: CarrierCredential;
  let newDevice = false;
  let refused = false;
  let denial: RemoteRefusal | undefined;
  let expired = false;
  let submitted = false;

  return async (_id, early, signal) => {
    if (refused) throw new ChannelPendingTrust();
    credential = await read(signal);
    if (credential.online === false && !enrollment.allowed()) throw new ChannelPendingTrust();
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
      if (!enrollment.allowed()) throw new ChannelPendingTrust();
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
          enrollment: (active) =>
            beginChannelGrant(
              {
                key,
                pin: scope.identityPin,
                sha256: async (bytes) =>
                  new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
                issueGrant(publicKey, grantSignal) {
                  if (!enrollment.allowed()) throw new ChannelPendingTrust();
                  return enrollment.issueGrant(publicKey, grantSignal ?? active);
                },
                ...(scope.label && { label: scope.label }),
                pending(review, cancel) {
                  submitted = true;
                  expired = false;
                  enrollment.pending(review, cancel);
                },
                approvalChanged(status) {
                  if (status.state === "denied") denial = "approval_denied";
                  if (status.state === "expired") expired = true;
                },
              },
              active,
            ),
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
      if (!connected.approval) return connected;
      const waiting = connected.approval.then(
        () => enrollment.review(),
        (error: unknown) => {
          if (expired && !signal.aborted) {
            // The previous grant is spent. A new approval uses a fresh handshake and commitment.
            submitted = false;
            connector = undefined;
            enrollment.review();
          } else if (signal.aborted) enrollment.review();
          else if (error instanceof AccessRefused && denial) {
            refused = true;
            enrollment.review(undefined, denial);
          } else enrollment.review();
          throw error;
        },
      );
      void waiting.catch(() => {});
      return { ...connected, approval: waiting };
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
export function createChannelWorkerHost(
  connect: ScopeConnect = connectRelay,
): (port: ChannelPort) => void {
  const bindings = new Map<string, Binding>();
  const manager = createChannelManager({
    connect(key, intent, signal) {
      const binding = bindings.get(key);
      if (!binding) return Promise.reject(new Error("The Workbench scope is closed."));
      return binding.connect(binding.scope.environmentId, intent, signal);
    },
    mark,
    retryPendingTrust: (key) => {
      const binding = bindings.get(key);
      return binding !== undefined && hasForeground(binding);
    },
  });

  function mark(key: string, phase: RelayPhase) {
    const binding = bindings.get(key);
    const parsed = channelPortPhaseSchema.safeParse(phase);
    if (!binding || !parsed.success) return;
    const at = performance.timeOrigin + performance.now();
    for (const owner of binding.owners)
      if (!owner.activity.signal.aborted)
        send(owner.port, { kind: "phase", id: owner.id, phase: parsed.data, at });
  }

  function localConnect(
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
      const { reply, port } = await requestOwner(owner, { kind: "local-carrier" }, signal);
      if (port) return openLocalChannel(createLocalPortChannelCarrier(port, signal));
      if (reply.kind === "local-carrier" && reply.origin)
        return openLocalChannel(createLoopbackChannelCarrier(new URL(reply.origin), signal));
      if (reply.kind === "local-carrier" && reply.updateRequired)
        throw new RelayCloseError(
          RELAY_V2_CLOSE.environment_update_required,
          "environment_update_required",
        );
      throw new Error("The Local owner carrier is unavailable.");
    };
  }

  function bindingFor(scope: WorkbenchChannelScope): Binding | undefined {
    const key = scopeKey(scope);
    const existing = bindings.get(key);
    if (existing) {
      if (
        !("type" in existing.scope) &&
        !("type" in scope) &&
        existing.scope.identityPin !== scope.identityPin
      )
        return;
      clearTimeout(existing.idle);
      return existing;
    }
    const binding: Binding = {
      key,
      scope,
      owners: new Set(),
      warm: false,
      connect:
        "type" in scope
          ? (...args) => localConnect(binding, scope)(...args)
          : connect(
              scope,
              (signal) => readCredential(binding, scope, signal),
              (phase) => {
                if (bindings.get(key) === binding) mark(key, phase);
              },
              {
                allowed: () => hasForeground(binding),
                async issueGrant(publicKey, signal) {
                  const owner = [...binding.owners].find(foreground);
                  if (!owner) throw new Error("No Account attachment for device enrollment.");
                  const { reply } = await requestOwner(
                    owner,
                    { kind: "grant", key: publicKey },
                    signal,
                  );
                  if (reply.kind === "grant" && reply.grant) return reply.grant;
                  approval(binding, undefined, "not_in_account");
                  throw new Error("The Account did not issue this Environment grant.");
                },
                pending(review, cancel) {
                  binding.cancelApproval = cancel;
                  approval(binding, review);
                },
                review(review, refusal) {
                  if (!review) binding.cancelApproval = undefined;
                  approval(binding, review, refusal);
                },
              },
            ),
    };
    bindings.set(key, binding);
    return binding;
  }

  function retire(binding: Binding) {
    if (bindings.get(binding.key) !== binding) return;
    bindings.delete(binding.key);
    manager.disconnect(binding.key);
  }

  const topicDefinitions = new Map<
    string,
    { definition: ChannelTopic<unknown>; references: number }
  >();

  function subscribeValue(
    binding: Binding,
    definition: ChannelTopic<unknown>,
    publish: (state: TopicState<unknown>) => void,
    seed?: { cursor: TopicCursor; value: unknown },
  ) {
    const key = definition.key ?? definition.path;
    const entry = topicDefinitions.get(key) ?? { definition, references: 0 };
    topicDefinitions.set(key, entry);
    entry.references++;
    const stop = manager.subscribe(binding.key, entry.definition, publish, seed);
    return () => {
      stop();
      if (--entry.references === 0) topicDefinitions.delete(key);
    };
  }

  const prewarm = new ChannelPrewarm((key) => {
    const binding = bindings.get(key);
    if (!binding || "type" in binding.scope) return noOp;
    binding.warm = true;
    const stop = subscribeValue(binding, valueTopic(ENVIRONMENT_STREAM_PATH, {}), noOp);
    for (const owner of binding.owners) syncTopics(owner);
    return () => {
      binding.warm = false;
      for (const owner of binding.owners) syncTopics(owner);
      if (hasForeground(binding)) {
        // Leave the first value available while the routed view attaches its own topic.
        setTimeout(stop, IDLE_MS);
      } else {
        stop();
        manager.pause(key);
      }
    };
  });

  function sync(owner: Attachment) {
    const binding = owner.binding;
    const active = foreground(owner);
    if (owner.activity.signal.aborted) {
      owner.observe?.();
      owner.observe = undefined;
    } else {
      owner.observe ??= manager.observe(binding.key, (state) =>
        send(owner.port, { kind: "status", id: owner.id, state }),
      );
    }
    if (active && !owner.inbox) {
      owner.inbox = manager.subscribe(
        binding.key,
        inboxChannelTopic,
        (state) => {
          if (state.cursor && state.value)
            owner.inboxSeed = { cursor: state.cursor, value: state.value };
          else if (state.value === undefined && !state.cursor) owner.inboxSeed = undefined;
          send(owner.port, { kind: "inbox", id: owner.id, state });
        },
        owner.inboxSeed,
      );
    } else if (!active) {
      owner.inbox?.();
      owner.inbox = undefined;
    }
    syncTopics(owner);
    if (owner.activity.signal.aborted) prewarm.delete(owner.id);
    else prewarm.set(owner.id, binding.key, owner.demand);
    if (!hasForeground(binding) && !binding.warm) manager.pause(binding.key);
  }

  function postponeHiddenRelease(owner: Attachment, visible: boolean) {
    if (visible) {
      clearTimeout(owner.hiddenTimer);
      owner.hiddenTimer = undefined;
      if (!owner.activity.signal.aborted) return;
      owner.activity = new AbortController();
      notifyApproval(owner);
      sync(owner);
    } else if (!owner.hiddenTimer && !owner.activity.signal.aborted) {
      owner.hiddenTimer = setTimeout(() => {
        owner.hiddenTimer = undefined;
        owner.activity.abort();
        for (const callback of owner.pending.values()) callback();
        sync(owner);
      }, HIDDEN_MS);
    }
  }

  function detach(owner: Attachment) {
    const { binding } = owner;
    clearTimeout(owner.hiddenTimer);
    owner.lifetime.abort();
    owner.activity.abort();
    for (const callback of owner.pending.values()) callback();
    binding.owners.delete(owner);
    sync(owner);
    owner.topics.clear();
    if (binding.owners.size) return;
    binding.idle = setTimeout(() => retire(binding), IDLE_MS);
  }

  return (port) => {
    const attachments = new Map<string, Attachment>();
    port.addEventListener("message", ({ data, ports }: MessageEvent<unknown>) => {
      const parsed = channelPortInputSchema.safeParse(data);
      const [peer] = ports;
      if (!parsed.success) {
        peer?.close();
        return;
      }
      const input = parsed.data;
      const owner = attachments.get(input.id);
      if (input.kind === "attach") {
        if (owner) return;
        const binding = bindingFor(input.scope);
        if (!binding) {
          send(port, {
            kind: "status",
            id: input.id,
            state: { status: "offline", failure: "certificate" },
          });
          return;
        }
        const created: Attachment = {
          id: input.id,
          port,
          binding,
          demand: input.warm ?? "current",
          activity: new AbortController(),
          pending: new Map(),
          topics: new Map(),
          lifetime: new AbortController(),
        };
        attachments.set(input.id, created);
        binding.owners.add(created);
        notifyApproval(created);
        sync(created);
        postponeHiddenRelease(created, input.visible ?? true);
        return;
      }
      if (!owner) {
        peer?.close();
        return;
      }
      if (
        input.kind === "credentials" ||
        input.kind === "grant" ||
        input.kind === "local-carrier"
      ) {
        const accept = owner.pending.get(input.request);
        if (accept) accept(input, peer);
        else peer?.close();
        return;
      }
      if (input.kind === "visibility") {
        postponeHiddenRelease(owner, input.visible);
        return;
      }
      if (input.kind === "demand") {
        owner.demand = input.demand;
        sync(owner);
        return;
      }
      if (input.kind === "topic-close") {
        owner.topics.get(input.request)?.stop?.();
        owner.topics.delete(input.request);
        return;
      }
      if (input.kind === "topic-open") {
        if (
          bindings.get(owner.binding.key) !== owner.binding ||
          owner.topics.size >= 20 ||
          owner.topics.has(input.request)
        )
          return;
        const { path, ...parameters } = input.target;
        const definition = valueTopic(path, parameters);
        let seed =
          input.seed && "value" in input.seed
            ? { cursor: input.seed.cursor, value: input.seed.value }
            : undefined;
        const topic: OwnerTopic = {
          light: path === ENVIRONMENT_STREAM_PATH || path === "/api/layout/watch",
          start: () =>
            subscribeValue(
              owner.binding,
              definition,
              (state) => {
                if (state.cursor && state.value !== undefined)
                  seed = { cursor: state.cursor, value: state.value };
                else if (!state.cursor) seed = undefined;
                send(port, { kind: "topic-state", id: input.id, request: input.request, state });
              },
              seed,
            ),
        };
        owner.topics.set(input.request, topic);
        syncTopics(owner);
        return;
      }
      if (input.kind === "request" || input.kind === "upgrade") {
        if (peer && foreground(owner) && bindings.get(owner.binding.key) === owner.binding)
          serveChannelOperation(manager, owner.binding.key, input, peer, owner.activity.signal);
        else peer?.close();
        return;
      }
      if (input.kind === "cancel-approval") {
        const binding = owner.binding;
        const cancel = binding.cancelApproval;
        const lifetime = AbortSignal.any([owner.lifetime.signal, AbortSignal.timeout(4_000)]);
        binding.cancelApproval = undefined;
        void (cancel?.(lifetime) ?? Promise.resolve()).then(
          () => {
            if (cancel) {
              approval(binding);
              retire(binding);
            }
            send(port, {
              kind: "approval-canceled",
              id: input.id,
              request: input.request,
              ok: true,
            });
          },
          () => {
            send(port, {
              kind: "approval-canceled",
              id: input.id,
              request: input.request,
              ok: false,
            });
          },
        );
        return;
      }
      if (
        input.kind === "probe" &&
        !owner.activity.signal.aborted &&
        bindings.get(owner.binding.key) === owner.binding
      )
        manager.probe(owner.binding.key);
      if (input.kind === "retire") retire(owner.binding);
      if (input.kind === "retire" || input.kind === "detach") {
        attachments.delete(input.id);
        detach(owner);
      }
    });
    port.addEventListener("close", () => {
      for (const owner of attachments.values()) detach(owner);
      attachments.clear();
    });
    port.start();
  };
}
