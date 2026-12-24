import { environmentTopic } from "@sigo/environment/client";
import {
  ChannelPrewarm,
  createChannelManager,
  type ChannelTopic,
  type TopicState,
  type RelayPhase,
} from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import { inboxChannelTopic } from "@sigo/terminals/client";

import { refuseTerminalRecords, serveTerminalRecords } from "./channel-operation.ts";
import {
  channelPortInputSchema,
  channelPortPhaseSchema,
  type ChannelPort,
  type WorkbenchChannelScope,
} from "./channel-port.ts";
import {
  type Attachment,
  type OwnerTopic,
  type Binding,
  IDLE_MS,
  HIDDEN_MS,
  noOp,
  follows,
  foreground,
  hasForeground,
  mayAsk,
  seatOf,
  servesCalls,
  syncTopics,
  scopeKey,
  send,
  requestOwner,
  readCredential,
  approval,
  notifyApproval,
  type ScopeConnect,
  connectRelay,
  localConnect,
} from "./channel-worker-admission.ts";
import { refuseProtoStream, serveProtoStream } from "./channel-worker-proto-stream.ts";
import { topicOf } from "./channel-worker-topics.ts";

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
      return binding !== undefined && [...binding.owners].some(mayAsk);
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
                allowed: () => [...binding.owners].some(mayAsk),
                async issueGrant(publicKey, signal) {
                  const owner = [...binding.owners].find(mayAsk);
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
    const { key } = definition;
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
    const stop = subscribeValue(binding, environmentTopic, noOp);
    for (const owner of binding.owners) {
      syncInbox(owner);
      syncTopics(owner);
    }
    return () => {
      binding.warm = false;
      for (const owner of binding.owners) {
        syncInbox(owner);
        syncTopics(owner);
      }
      if (hasForeground(binding)) {
        // Leave the first value available while the routed view attaches its own topic.
        setTimeout(stop, IDLE_MS);
      } else {
        stop();
        manager.pause(key);
      }
    };
  });

  function syncInbox(owner: Attachment) {
    const binding = owner.binding;
    if (follows(owner) && !owner.inbox) {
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
    } else if (!follows(owner)) {
      owner.inbox?.();
      owner.inbox = undefined;
    }
  }

  function sync(owner: Attachment) {
    const binding = owner.binding;
    if (owner.activity.signal.aborted) {
      owner.observe?.();
      owner.observe = undefined;
    } else {
      owner.observe ??= manager.observe(binding.key, (state) =>
        send(owner.port, { kind: "status", id: owner.id, state }),
      );
    }
    if (owner.activity.signal.aborted) prewarm.delete(owner.id);
    else prewarm.set(owner.id, binding.key, seatOf(owner.demand));
    // Another tab that only follows the Inbox reads through the one in front.
    for (const attachment of new Set([...binding.owners, owner])) {
      syncInbox(attachment);
      syncTopics(attachment);
    }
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
          demand: input.demand ?? "current",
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
        // A computer that did not trust this browser was left alone until a person opened it.
        if (mayAsk(owner) && manager.state(owner.binding.key).status === "pending-approval")
          manager.probe(owner.binding.key);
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
        const { definition, light } = topicOf(input.target);
        let seed =
          input.seed && "value" in input.seed
            ? { cursor: input.seed.cursor, value: input.seed.value }
            : undefined;
        const topic: OwnerTopic = {
          light,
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
      if (input.kind === "terminal-records") {
        if (!peer) return;
        if (bindings.get(owner.binding.key) !== owner.binding)
          refuseTerminalRecords(peer, "closed");
        else if (!foreground(owner)) refuseTerminalRecords(peer, "hidden");
        else serveTerminalRecords(manager, owner.binding.key, input, peer, owner.activity.signal);
        return;
      }
      if (input.kind === "proto-stream") {
        if (
          peer &&
          servesCalls(owner, bindings, manager.state(owner.binding.key).status === "live")
        )
          serveProtoStream(manager, owner.binding.key, input, peer, owner.activity.signal);
        else if (peer) refuseProtoStream(peer);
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
