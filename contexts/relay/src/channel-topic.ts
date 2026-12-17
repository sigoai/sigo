import type { EarlyIntent, Session, Stream } from "@sigo/secure-channel";

import type { TopicCursor, TopicPublication } from "./topic.ts";

/** First subscription of a connection, requested in the handshake and pushed by the Environment. */
export interface EarlyTopic<Value> {
  intent(cursor: TopicCursor | undefined): EarlyIntent;
  /** Read the pushed stream, or return undefined when it belongs to another topic. */
  accept(
    stream: Stream,
    cursor: TopicCursor | undefined,
    signal: AbortSignal,
  ): AsyncIterable<TopicPublication<Value>> | undefined;
}

/** One live subscription that every subscriber of a channel shares over a single mux stream. */
export interface ChannelTopic<Value> {
  /** Identity of the subscription: its Protobuf method and typed parameters (`topicKey`). */
  readonly key: string;
  /** Short name used in timing marks, for example `inbox`. */
  readonly name: string;
  readonly early?: EarlyTopic<Value>;
  /** Open the stream from the applied cursor. Aborting `signal` must end it. */
  open(
    session: Session,
    cursor: TopicCursor | undefined,
    signal: AbortSignal,
  ): AsyncIterable<TopicPublication<Value>>;
}
