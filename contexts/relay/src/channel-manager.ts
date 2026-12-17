import type { Session, Stream } from "@sigo/secure-channel";
import { z } from "zod";

import {
  decodeChannelJson,
  encodeChannelJson,
  openChannelStream,
  readChannelStream,
  readChannelJson,
} from "./channel-stream.ts";
import {
  CHANNEL_PING_PATH,
  MOBILE_CHANNEL_IDLE_MS,
  RELAY_V2_CLOSE,
  type TopicCursor,
} from "./contract.ts";
import { RelayCloseError } from "./data-carrier.ts";
import type { ChannelTopic, TopicState } from "./topic.ts";

const HEARTBEAT_MS = 15_000;
const DEAD_MS = 30_000;
const RETRY_MAX_MS = 30_000;
const IDLE_MS = 2_000;
const pathSchema = z.object({ path: z.string() });

export * from "./channel-manager-state.ts";
import { createChannelOperations } from "./channel-manager-operations.ts";
import {
  CHANNEL_RETRY_MIN_MS,
  hasBlockingFailure,
  TopicBinding,
  ChannelRevoked,
  ChannelCertificateRejected,
  LocalOwnerRequired,
  ChannelPendingTrust,
  type ChannelManager,
  type ChannelManagerOptions,
  type ChannelState,
  type Entry,
  type Attempt,
} from "./channel-manager-state.ts";
import { channelTopics } from "./channel-manager-topics.ts";

function update(target: Entry, state: ChannelState): void {
  if (target.state.status === state.status && target.state.failure === state.failure) return;
  target.state = state;
  for (const listener of target.listeners) listener(state);
}

function stop(target: Entry, preserve = false) {
  clearTimeout(target.retry);
  clearTimeout(target.idle);
  const attempt = target.attempt;
  target.attempt = undefined;
  clearInterval(attempt?.heartbeat);
  attempt?.controller.abort();
  attempt?.session?.close();
  for (const topic of target.topics.values()) {
    clearTimeout(topic.retry);
    topic.set(preserve ? { ...topic.state, live: false } : { live: false });
  }
  if (!hasBlockingFailure(target.state)) update(target, { status: "offline" });
}

export function createChannelManager(options: ChannelManagerOptions): ChannelManager {
  const { readTopic, readProtoTopic, requestTopic, retryTopic, resumeTopics } = channelTopics(
    (environmentId, phase) => options.mark?.(environmentId, phase),
    options.openProtoTopic
      ? (session, topic, cursor, signal) => options.openProtoTopic?.(session, topic, cursor, signal)
      : undefined,
  );
  const entries = new Map<string, Entry>();
  let foreground = true;
  let mobileIdle: ReturnType<typeof setTimeout> | undefined;

  function entry(environmentId: string) {
    let existing = entries.get(environmentId);
    if (!existing) {
      existing = {
        environmentId,
        topics: new Map(),
        listeners: new Set(),
        state: { status: "offline" },
        delay: CHANNEL_RETRY_MIN_MS,
        operations: 0,
      };
      entries.set(environmentId, existing);
    }
    return existing;
  }

  function fail(target: Entry, attempt: Attempt, error: unknown) {
    if (target.attempt !== attempt) return;
    target.attempt = undefined;
    clearInterval(attempt.heartbeat);
    attempt.controller.abort(error);
    attempt.session?.close();
    const revoked = error instanceof ChannelRevoked;
    for (const topic of target.topics.values()) {
      clearTimeout(topic.retry);
      if (revoked) topic.set({ live: false });
      else topic.set({ ...topic.state, live: false });
    }
    if (revoked) {
      update(target, { status: "offline", failure: "revoked" });
      return;
    }
    if (error instanceof LocalOwnerRequired) {
      update(target, { status: "offline", failure: "owner-required" });
      return;
    }
    if (error instanceof ChannelCertificateRejected) {
      update(target, { status: "offline", failure: "certificate" });
      return;
    }
    if (
      error instanceof RelayCloseError &&
      error.code === RELAY_V2_CLOSE.environment_update_required
    ) {
      update(target, { status: "update-required" });
      return;
    }
    update(
      target,
      error instanceof ChannelPendingTrust
        ? { status: "pending-approval" }
        : { status: "offline", failure: "unreachable" },
    );
    if (
      !foreground ||
      !target.topics.size ||
      (error instanceof ChannelPendingTrust &&
        options.retryPendingTrust?.(target.environmentId) === false)
    )
      return;
    target.retry = setTimeout(() => void start(target).catch(() => {}), target.delay);
    target.delay = Math.min(RETRY_MAX_MS, target.delay * 2);
  }

  function heartbeat(target: Entry, attempt: Attempt, announceMobile = false) {
    const session = attempt.session;
    if (
      (!foreground && !announceMobile) ||
      !session ||
      attempt.probing ||
      target.state.status !== "live"
    )
      return;
    attempt.probing = true;
    void (async () => {
      const age = performance.now() - (attempt.lastAlive ?? performance.now());
      const timer = setTimeout(
        () => fail(target, attempt, new Error("Secure channel heartbeat timed out.")),
        Math.max(500, DEAD_MS - age),
      );
      let stream: Stream | undefined;
      try {
        stream = await openChannelStream(
          session,
          CHANNEL_PING_PATH,
          { priority: "control" },
          { method: "POST", body: options.mobile ? { mobile: true } : {} },
        );
        const { head } = await readChannelStream(stream);
        if (head.status !== 204) throw new Error("Secure channel heartbeat refused.");
        attempt.lastAlive = performance.now();
      } finally {
        clearTimeout(timer);
        stream?.reset();
        attempt.probing = false;
      }
    })().catch((error) => fail(target, attempt, error));
  }

  function start(target: Entry): Promise<Session> {
    clearTimeout(target.retry);
    clearTimeout(target.idle);
    if (target.state.failure === "revoked") return Promise.reject(new ChannelRevoked());
    if (target.state.failure === "certificate")
      return Promise.reject(new ChannelCertificateRejected());
    if (target.attempt?.ready) return target.attempt.ready;
    const attempt: Attempt = { controller: new AbortController() };
    target.attempt = attempt;
    const early = [...target.topics.values()].find(({ definition }) => definition.early);
    const intent = early && {
      operation: early.definition.path,
      payload: encodeChannelJson(
        early.definition.request?.(early.state.cursor) ?? { cursor: early.state.cursor },
      ),
    };
    const { signal } = attempt.controller;
    attempt.ready = Promise.resolve()
      .then(async () => {
        const connected = await options.connect(target.environmentId, intent, signal);
        const { session } = connected;
        if (signal.aborted) session.close();
        signal.throwIfAborted();
        attempt.session = session;
        options.mark?.(target.environmentId, "handshake-complete");
        void session.closed.then((error) => fail(target, attempt, error));
        let waitingEarly =
          connected.approval || connected.earlyAccepted === false ? undefined : early;
        const first = waitingEarly;
        const earlyTimeout =
          first &&
          setTimeout(
            () => fail(target, attempt, new Error("Missing early topic stream.")),
            HEARTBEAT_MS,
          );
        signal.addEventListener("abort", () => clearTimeout(earlyTimeout), { once: true });
        session.onStream((stream) => {
          const topic = waitingEarly;
          if (!topic) return stream.reset();
          if (options.acceptProtoEarlyTopic) {
            const publications = options.acceptProtoEarlyTopic(
              stream,
              topic.definition,
              topic.state.cursor,
              signal,
            );
            if (publications) {
              waitingEarly = undefined;
              clearTimeout(earlyTimeout);
              stream.close();
              void readProtoTopic(target, attempt, topic, publications, stream);
              return;
            }
          }
          const route = pathSchema.safeParse(decodeChannelJson(stream.options.metadata));
          if (!route.success || route.data.path !== topic.definition.path) return stream.reset();
          waitingEarly = undefined;
          clearTimeout(earlyTimeout);
          stream.close();
          void readTopic(target, attempt, topic, stream, true).catch(() =>
            retryTopic(target, attempt, topic),
          );
        });
        if (connected.approval) {
          update(target, { status: "pending-approval" });
          await connected.approval;
          signal.throwIfAborted();
        }
        attempt.lastAlive = performance.now();
        target.delay = CHANNEL_RETRY_MIN_MS;
        update(target, { status: "live" });
        if (foreground) {
          attempt.heartbeat = setInterval(() => heartbeat(target, attempt), HEARTBEAT_MS);
        }
        if (options.mobile) heartbeat(target, attempt, true);
        for (const topic of target.topics.values()) {
          if (topic !== first) requestTopic(target, attempt, session, topic);
        }
        return session;
      })
      .catch((error) => {
        fail(target, attempt, error);
        throw error;
      });
    update(target, { status: "connecting" });
    return attempt.ready;
  }

  function idle(target: Entry) {
    if (
      !foreground ||
      target.operations ||
      target.topics.size ||
      entries.get(target.environmentId) !== target
    )
      return;
    clearTimeout(target.retry);
    clearTimeout(target.idle);
    target.idle = setTimeout(() => {
      if (target.listeners.size) stop(target);
      else disconnect(target.environmentId);
    }, IDLE_MS);
  }

  function retainOperation(target: Entry) {
    target.operations += 1;
    clearTimeout(target.idle);
    return () => {
      target.operations -= 1;
      idle(target);
    };
  }

  function disconnect(environmentId: string) {
    const target = entries.get(environmentId);
    if (!target) return;
    entries.delete(environmentId);
    stop(target);
  }

  const { openOperation, openRequest, openUpgrade, openRawStream } = createChannelOperations(
    entry,
    start,
    retainOperation,
    options.openProtoRequest
      ? (session, path, body, requestOptions) =>
          options.openProtoRequest?.(session, path, body, requestOptions)
      : undefined,
    options.openProtoStream
      ? (session, path, streamOptions, signal) =>
          options.openProtoStream?.(session, path, streamOptions, signal)
      : undefined,
  );

  return {
    observe(environmentId, listener) {
      const target = entry(environmentId);
      target.listeners.add(listener);
      listener(target.state);
      return () => {
        target.listeners.delete(listener);
        idle(target);
      };
    },
    subscribe<Value>(
      environmentId: string,
      definition: ChannelTopic<Value>,
      listener: (state: TopicState<Value>) => void,
      seed?: { cursor: TopicCursor; value: Value },
    ) {
      const target = entry(environmentId);
      // The definition identity fixes the value type of a shared topic binding.
      const key = definition.key ?? definition.path;
      const existing = target.topics.get(key);
      if (existing && existing.definition !== definition)
        throw new Error("Conflicting topic definition.");
      let topic: TopicBinding<Value>;
      if (existing) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The checked definition identity fixes the stored value type.
        topic = existing as TopicBinding<Value>;
      } else topic = new TopicBinding(definition, seed);
      topic.listeners.add(listener);
      listener(topic.state);
      if (!existing) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this typed registration calls the erased topic's subscriber set.
        const erased = topic as TopicBinding<unknown>;
        target.topics.set(key, erased);
        if (target.state.status === "live" && target.attempt?.session)
          requestTopic(target, target.attempt, target.attempt.session, erased);
      }
      void start(target).catch(() => {});
      return () => {
        topic.listeners.delete(listener);
        if (topic.listeners.size || target.topics.get(key) !== topic) return;
        target.topics.delete(key);
        clearTimeout(topic.retry);
        topic.stream?.reset();
        idle(target);
      };
    },
    async request(environmentId, path, body, options) {
      const response = await openRequest(environmentId, path, body, options);
      return { ...response.head, body: await readChannelJson(response.body) };
    },
    openRequest,
    openStream(environmentId, path, options, signal) {
      return openOperation(environmentId, path, options, { method: "UPGRADE" }, signal);
    },
    openUpgrade,
    openRawStream,
    probe(environmentId) {
      const target = entries.get(environmentId);
      if (
        !foreground ||
        !target ||
        hasBlockingFailure(target.state) ||
        (!target.topics.size && !target.operations)
      )
        return;
      if (target.attempt) {
        heartbeat(target, target.attempt);
        resumeTopics(target, target.attempt);
      } else void start(target).catch(() => {});
    },
    setForeground(active) {
      if (!options.mobile || active === foreground) return;
      foreground = active;
      clearTimeout(mobileIdle);
      if (!active) {
        for (const target of entries.values()) {
          clearTimeout(target.idle);
          clearTimeout(target.retry);
          clearInterval(target.attempt?.heartbeat);
        }
        mobileIdle = setTimeout(() => {
          for (const target of entries.values()) stop(target, true);
        }, MOBILE_CHANNEL_IDLE_MS);
        return;
      }
      for (const target of entries.values()) {
        const attempt = target.attempt;
        if (attempt?.session && target.state.status === "live") {
          heartbeat(target, attempt);
          attempt.heartbeat = setInterval(() => heartbeat(target, attempt), HEARTBEAT_MS);
        } else if (!attempt && target.topics.size && !hasBlockingFailure(target.state)) {
          void start(target).catch(() => {});
        }
        idle(target);
      }
    },
    pause(environmentId) {
      const target = entries.get(environmentId);
      if (target) stop(target, true);
    },
    disconnect,
    dispose() {
      clearTimeout(mobileIdle);
      for (const environmentId of entries.keys()) disconnect(environmentId);
    },
  };
}
