import type { EarlyIntent, Session, Stream, StreamOptions } from "@sigo/secure-channel";

import { type ChannelRead, type ChannelResponseHead } from "./channel-stream.ts";
import { type TopicCursor } from "./contract.ts";
import type { RelayPhase } from "./timing.ts";
import type { ChannelTopic, TopicPublication, TopicState } from "./topic.ts";

export const CHANNEL_RETRY_MIN_MS = 150;

export type ChannelStatus =
  | "connecting"
  | "live"
  | "offline"
  | "update-required"
  | "pending-approval";

export interface ChannelState {
  readonly status: ChannelStatus;
  readonly failure?: "revoked" | "certificate" | "owner-required" | "unreachable";
}

export function hasBlockingFailure({ failure }: ChannelState): boolean {
  return failure !== undefined && failure !== "unreachable";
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

export class LocalOwnerRequired extends Error {
  constructor() {
    super("The Local owner session is missing or has expired.");
    this.name = "LocalOwnerRequired";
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

export interface ProtoStreamOpen {
  readonly stream: Stream;
  readonly opened: ChannelRead;
}

export interface ChannelManagerOptions {
  readonly mobile?: boolean;
  retryPendingTrust?(environmentId: string): boolean;
  connect(
    environmentId: string,
    early: EarlyIntent | undefined,
    signal: AbortSignal,
  ): Promise<ConnectedChannel>;
  mark?(environmentId: string, phase: RelayPhase): void;
  /** Optional Protobuf RPC request handler running on the active mux `Session`. */
  openProtoRequest?(
    session: Session,
    path: string,
    body: unknown,
    options: ChannelRequestOptions,
  ): Promise<ChannelRead> | undefined;
  /** Optional Protobuf topic stream handler running on the active mux `Session`. */
  openProtoTopic?(
    session: Session,
    topic: ChannelTopic<unknown>,
    cursor: TopicCursor | undefined,
    signal: AbortSignal,
  ): AsyncIterable<TopicPublication<unknown>> | undefined;
  /** Optional Protobuf handler for server-initiated early topic streams (even stream ID, ADR-0066). */
  acceptProtoEarlyTopic?(
    stream: Stream,
    topic: ChannelTopic<unknown>,
    cursor: TopicCursor | undefined,
    signal: AbortSignal,
  ): AsyncIterable<TopicPublication<unknown>> | undefined;
  /** Optional Protobuf/raw mux stream opener running on the active mux `Session` (e.g. rev-7 terminal records). */
  openProtoStream?(
    session: Session,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    signal?: AbortSignal,
  ): Promise<ProtoStreamOpen> | undefined;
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
  /** Open a bidirectional upgrade stream and return both the writable `Stream` and readable `ChannelRead`. */
  openUpgrade(
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    signal?: AbortSignal,
  ): Promise<ProtoStreamOpen>;
  /** Open a raw mux stream with caller-supplied metadata (Protobuf RPC clients). */
  openRawStream(
    environmentId: string,
    options: StreamOptions,
    signal?: AbortSignal,
  ): Promise<Stream>;
  /** Check that the channel is alive, and retry its waiting topics now instead of after their backoff. */
  probe(environmentId: string): void;
  setForeground(active: boolean): void;
  pause(environmentId: string): void;
  disconnect(environmentId: string): void;
  dispose(): void;
}

function equalCursor(a: TopicCursor, b: TopicCursor) {
  return a.generation === b.generation && a.seq === b.seq;
}

export class TopicBinding<Value> {
  readonly listeners: Set<(state: TopicState<Value>) => void> = new Set();
  readonly definition: ChannelTopic<Value>;
  state: TopicState<Value>;
  staged: TopicState<Value> | undefined;
  stream?: Stream | undefined;
  retry?: ReturnType<typeof setTimeout> | undefined;
  delay: number = CHANNEL_RETRY_MIN_MS;

  constructor(definition: ChannelTopic<Value>, seed?: { cursor: TopicCursor; value: Value }) {
    this.definition = definition;
    this.state = { ...seed, live: false };
  }

  set(state: TopicState<Value>): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  apply(frame: TopicPublication<Value>, catchingUp: boolean): void {
    const base = catchingUp ? (this.staged ?? this.state) : this.state;
    const applied = base.cursor;
    const cursor = frame.cursor;
    if (frame.kind === "caught-up") {
      if (!catchingUp && applied?.generation === cursor.generation && applied.seq >= cursor.seq)
        return;
      if (!applied || !equalCursor(cursor, applied))
        throw new Error("Unexpected topic catch-up cursor.");
      if (!this.state.live) this.set({ value: base.value!, cursor, live: true });
      this.staged = undefined;
      return;
    }
    if (applied?.generation === cursor.generation && applied.seq >= cursor.seq) return;
    if (frame.kind === "snapshot") {
      if (applied && applied.generation !== cursor.generation && !catchingUp)
        throw new Error("Topic generation changed after catch-up.");
      const next = { value: frame.apply(), cursor, live: this.state.live };
      // A fresh early Inbox can paint the authenticated snapshot before the client ACK.
      if (catchingUp && !(this.definition.early && !applied)) this.staged = next;
      else this.set(next);
    } else {
      if (
        !applied ||
        !equalCursor(applied, frame.from) ||
        frame.from.generation !== cursor.generation ||
        base.value === undefined
      )
        throw new Error("Topic changes do not follow the applied cursor.");
      const next = { value: frame.apply(base.value), cursor, live: this.state.live };
      if (catchingUp) this.staged = next;
      else this.set(next);
    }
  }
}

export interface Attempt {
  readonly controller: AbortController;
  session?: Session;
  ready?: Promise<Session>;
  probing?: boolean;
  lastAlive?: number;
  heartbeat?: ReturnType<typeof setInterval>;
}

export interface Entry {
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
