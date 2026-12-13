import type { EarlyIntent, Session, Stream, StreamOptions } from "@sigo/secure-channel";
import { z } from "zod";

import {
  decodeChannelJson,
  encodeChannelJson,
  openChannelStream,
  readChannelEvents,
  readChannelStream,
  readChannelJson,
  type ChannelRead,
  type ChannelResponseHead,
} from "./channel-stream.ts";
import { CHANNEL_PING_PATH, RELAY_V2_CLOSE, type TopicCursor } from "./contract.ts";
import { RelayCloseError } from "./data-carrier.ts";
import type { RelayPhase } from "./timing.ts";
import type { ChannelTopic, TopicPublication, TopicState } from "./topic.ts";

const HEARTBEAT_MS = 15_000;
const DEAD_MS = 30_000;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 30_000;
const IDLE_MS = 2_000;
const TOPIC_RETRY_MAX_MS = 5_000;
const pathSchema = z.object({ path: z.string() });

export type ChannelStatus =
  | "connecting"
  | "live"
  | "offline"
  | "update-required"
  | "pending-approval";

export interface ChannelState {
  readonly status: ChannelStatus;
  readonly failure?: "revoked" | "certificate";
}

export class ChannelRevoked extends Error {
  constructor() {
    super("The Environment revoked this device.");
    this.name = "ChannelRevoked";
  }
}

export class ChannelCertificateRejected extends Error {
  constructor() {
    super("The Environment channel certificate did not verify.");
    this.name = "ChannelCertificateRejected";
  }
}

export class ChannelPendingTrust extends Error {
  constructor() {
    super("The Environment has not approved this device.");
    this.name = "ChannelPendingTrust";
  }
}

export interface ConnectedChannel {
  readonly session: Session;
  /** Resolves after approval. A rejection closes the channel. */
  readonly approval?: Promise<void>;
  /** False if the connector could not present the early subscription. */
  readonly earlyAccepted?: false;
}

export interface ChannelManagerOptions {
  connect(
    environmentId: string,
    early: EarlyIntent | undefined,
    signal: AbortSignal,
  ): Promise<ConnectedChannel>;
  mark?(environmentId: string, phase: RelayPhase): void;
}

export interface ChannelRequestOptions {
  readonly signal?: AbortSignal;
  /** Recheck feature ownership immediately before sending. Throw to cancel dispatch. */
  beforeSend?(): void;
  readonly priority?: StreamOptions["priority"];
  readonly compressible?: boolean;
}

export interface ChannelManager {
  observe(environmentId: string, listener: (state: ChannelState) => void): () => void;
  subscribe<Value>(
    environmentId: string,
    topic: ChannelTopic<Value>,
    listener: (state: TopicState<Value>) => void,
    seed?: Readonly<{ cursor: TopicCursor; value: Value }>,
  ): () => void;
  request(
    environmentId: string,
    path: string,
    body: unknown,
    options?: ChannelRequestOptions,
  ): Promise<ChannelResponseHead & { body: unknown }>;
  /** Open a streaming POST. Consume its body or abort with the supplied signal to release it. */
  openRequest(
    environmentId: string,
    path: string,
    body: unknown,
    options?: ChannelRequestOptions,
  ): Promise<ChannelRead>;
  openStream(
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    signal?: AbortSignal,
  ): Promise<Stream>;
  probe(environmentId: string): void;
  disconnect(environmentId: string): void;
  dispose(): void;
}

function equalCursor(a: TopicCursor, b: TopicCursor) {
  return a.generation === b.generation && a.seq === b.seq;
}

class TopicBinding<Value> {
  readonly listeners = new Set<(state: TopicState<Value>) => void>();
  readonly definition: ChannelTopic<Value>;
  state: TopicState<Value>;
  stream?: Stream | undefined;
  retry?: ReturnType<typeof setTimeout> | undefined;
  delay = RETRY_MIN_MS;

  constructor(definition: ChannelTopic<Value>, seed?: { cursor: TopicCursor; value: Value }) {
    this.definition = definition;
    this.state = { ...seed, live: false };
  }

  set(state: TopicState<Value>) {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  apply(frame: TopicPublication<Value>, catchingUp: boolean) {
    const applied = this.state.cursor;
    const cursor = frame.cursor;
    if (frame.kind === "caught-up") {
      if (!catchingUp && applied?.generation === cursor.generation && applied.seq >= cursor.seq)
        return;
      if (!applied || !equalCursor(cursor, applied))
        throw new Error("Unexpected topic catch-up cursor.");
      if (!this.state.live) this.set({ ...this.state, live: true });
      return;
    }
    if (applied?.generation === cursor.generation && applied.seq >= cursor.seq) return;
    if (frame.kind === "snapshot") {
      if (applied && applied.generation !== cursor.generation && !catchingUp)
        throw new Error("Topic generation changed after catch-up.");
      this.set({ value: frame.apply(), cursor, live: this.state.live });
    } else {
      if (
        !applied ||
        !equalCursor(applied, frame.from) ||
        frame.from.generation !== cursor.generation ||
        this.state.value === undefined
      )
        throw new Error("Topic changes do not follow the applied cursor.");
      this.set({ value: frame.apply(this.state.value), cursor, live: this.state.live });
    }
  }
}

interface Attempt {
  readonly controller: AbortController;
  session?: Session;
  ready?: Promise<Session>;
  probing?: boolean;
  lastAlive?: number;
  heartbeat?: ReturnType<typeof setInterval>;
}

interface Entry {
  readonly environmentId: string;
  readonly topics: Map<string, TopicBinding<unknown>>;
  readonly listeners: Set<(state: ChannelState) => void>;
  state: ChannelState;
  attempt?: Attempt | undefined;
  retry?: ReturnType<typeof setTimeout> | undefined;
  idle?: ReturnType<typeof setTimeout> | undefined;
  delay: number;
  operations: number;
}

export function createChannelManager(options: ChannelManagerOptions): ChannelManager {
  const entries = new Map<string, Entry>();

  function entry(environmentId: string) {
    let existing = entries.get(environmentId);
    if (!existing) {
      existing = {
        environmentId,
        topics: new Map(),
        listeners: new Set(),
        state: { status: "offline" },
        delay: RETRY_MIN_MS,
        operations: 0,
      };
      entries.set(environmentId, existing);
    }
    return existing;
  }

  function update(target: Entry, state: ChannelState) {
    if (target.state.status === state.status && target.state.failure === state.failure) return;
    target.state = state;
    for (const listener of target.listeners) listener(state);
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
      else if (topic.state.live) topic.set({ ...topic.state, live: false });
    }
    if (revoked) {
      update(target, { status: "offline", failure: "revoked" });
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
    update(target, {
      status: error instanceof ChannelPendingTrust ? "pending-approval" : "offline",
    });
    if (!target.topics.size) return;
    target.retry = setTimeout(() => void start(target).catch(() => {}), target.delay);
    target.delay = Math.min(RETRY_MAX_MS, target.delay * 2);
  }

  async function readTopic(
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    stream: Stream,
    early: boolean,
  ) {
    const { signal } = attempt.controller;
    const path = topic.definition.path;
    if (signal.aborted || target.topics.get(path) !== topic) return stream.reset();
    topic.stream = stream;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const resumed = topic.state.cursor !== undefined;
    let catchingUp = true;
    let firstSnapshot = true;
    const timer = setTimeout(
      () => fail(target, attempt, new Error("Topic catch-up timed out.")),
      HEARTBEAT_MS,
    );
    try {
      const { head, body } = await readChannelStream(stream, early);
      if (head.status === 503) {
        // An unavailable projection can recover without disturbing concurrent operations.
        if (topic.state.live) topic.set({ ...topic.state, live: false });
        const session = attempt.session;
        if (session && !signal.aborted && target.topics.get(path) === topic) {
          topic.retry = setTimeout(() => {
            if (!signal.aborted && target.topics.get(path) === topic)
              requestTopic(target, attempt, session, topic);
          }, topic.delay);
          topic.delay = Math.min(TOPIC_RETRY_MAX_MS, topic.delay * 2);
        }
        return;
      }
      if (head.status !== 200) throw new Error("Topic subscription refused.");
      for await (const input of readChannelEvents(body)) {
        if (signal.aborted || target.topics.get(path) !== topic) return;
        const frame = topic.definition.parse(input);
        topic.apply(frame, catchingUp);
        if (frame.kind === "snapshot" && firstSnapshot) {
          firstSnapshot = false;
          options.mark?.(target.environmentId, `first-snapshot:${name}`);
        }
        if (frame.kind === "caught-up" && catchingUp) {
          clearTimeout(timer);
          catchingUp = false;
          target.delay = RETRY_MIN_MS;
          topic.delay = RETRY_MIN_MS;
          options.mark?.(target.environmentId, `live:${name}`);
          if (resumed) options.mark?.(target.environmentId, "resumed");
        }
      }
      throw new Error("Topic subscription closed.");
    } finally {
      clearTimeout(timer);
      if (topic.stream === stream) topic.stream = undefined;
      stream.reset();
    }
  }

  function requestTopic(
    target: Entry,
    attempt: Attempt,
    session: Session,
    topic: TopicBinding<unknown>,
  ) {
    void openChannelStream(
      session,
      topic.definition.path,
      { priority: "metadata", compressible: true },
      {
        method: "POST",
        body: { cursor: topic.state.cursor },
      },
    )
      .then((stream) => readTopic(target, attempt, topic, stream, false))
      .catch((error) => {
        if (target.topics.get(topic.definition.path) === topic) fail(target, attempt, error);
      });
  }

  function heartbeat(target: Entry, attempt: Attempt) {
    const session = attempt.session;
    if (!session || attempt.probing || target.state.status !== "live") return;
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
          { method: "POST", body: {} },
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
      payload: encodeChannelJson({ cursor: early.state.cursor }),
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
          const route = pathSchema.safeParse(decodeChannelJson(stream.options.metadata));
          const topic = waitingEarly;
          if (!route.success || !topic || route.data.path !== topic.definition.path)
            return stream.reset();
          waitingEarly = undefined;
          clearTimeout(earlyTimeout);
          stream.close();
          void readTopic(target, attempt, topic, stream, true).catch((error) => {
            if (target.topics.get(topic.definition.path) === topic) fail(target, attempt, error);
          });
        });
        if (connected.approval) {
          update(target, { status: "pending-approval" });
          await connected.approval;
          signal.throwIfAborted();
        }
        attempt.lastAlive = performance.now();
        update(target, { status: "live" });
        attempt.heartbeat = setInterval(() => heartbeat(target, attempt), HEARTBEAT_MS);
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
    if (target.operations || target.topics.size || entries.get(target.environmentId) !== target)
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

  function stop(target: Entry) {
    clearTimeout(target.retry);
    clearTimeout(target.idle);
    const attempt = target.attempt;
    target.attempt = undefined;
    clearInterval(attempt?.heartbeat);
    attempt?.controller.abort();
    attempt?.session?.close();
    for (const topic of target.topics.values()) {
      clearTimeout(topic.retry);
      topic.set({ live: false });
    }
    if (!target.state.failure) update(target, { status: "offline" });
  }

  function disconnect(environmentId: string) {
    const target = entries.get(environmentId);
    if (!target) return;
    entries.delete(environmentId);
    stop(target);
  }

  async function activeSession(target: Entry, signal?: AbortSignal): Promise<Session> {
    signal?.throwIfAborted();
    const ready = start(target);
    if (!signal) return ready;
    let abort: (() => void) | undefined;
    const canceled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([ready, canceled]);
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  }

  async function openOperation(
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    input: Parameters<typeof openChannelStream>[3],
    signal?: AbortSignal,
    beforeSend?: () => void,
  ) {
    signal?.throwIfAborted();
    const target = entry(environmentId);
    const release = retainOperation(target);
    try {
      const session = await activeSession(target, signal);
      signal?.throwIfAborted();
      beforeSend?.();
      const stream = await openChannelStream(session, path, options, input, signal);
      void stream.finished.then(release);
      return stream;
    } catch (error) {
      release();
      throw error;
    }
  }

  async function openRequest(
    environmentId: string,
    path: string,
    body: unknown,
    options: ChannelRequestOptions = {},
  ): Promise<ChannelRead> {
    const stream = await openOperation(
      environmentId,
      path,
      {
        priority: options.priority ?? "control",
        ...(options.compressible !== undefined && { compressible: options.compressible }),
      },
      { method: "POST", body },
      options.signal,
      () => options.beforeSend?.(),
    );
    try {
      const response = await readChannelStream(stream);
      return {
        head: response.head,
        body: {
          async *[Symbol.asyncIterator]() {
            try {
              yield* response.body;
            } finally {
              stream.reset();
            }
          },
        },
      };
    } catch (error) {
      stream.reset();
      throw error;
    }
  }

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
      const existing = target.topics.get(definition.path);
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
        target.topics.set(definition.path, erased);
        if (target.state.status === "live" && target.attempt?.session)
          requestTopic(target, target.attempt, target.attempt.session, erased);
      }
      void start(target).catch(() => {});
      return () => {
        topic.listeners.delete(listener);
        if (topic.listeners.size || target.topics.get(definition.path) !== topic) return;
        target.topics.delete(definition.path);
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
    probe(environmentId) {
      const target = entries.get(environmentId);
      if (!target || target.state.failure || (!target.topics.size && !target.operations)) return;
      if (target.attempt) heartbeat(target, target.attempt);
      else void start(target).catch(() => {});
    },
    disconnect,
    dispose() {
      for (const environmentId of entries.keys()) disconnect(environmentId);
    },
  };
}
