import type { Session, Stream } from "@sigo/secure-channel";

import {
  CHANNEL_RETRY_MIN_MS,
  type Attempt,
  type ChannelManagerOptions,
  type Entry,
  type TopicBinding,
} from "./channel-manager-state.ts";
import { openChannelStream, readChannelEvents, readChannelStream } from "./channel-stream.ts";
import { TopicUnavailable } from "./topic-stream.ts";
import type { TopicPublication } from "./topic.ts";

const TOPIC_CATCH_UP_MS = 15_000;
const TOPIC_RETRY_MAX_MS = 5_000;

interface ChannelTopics {
  retryTopic: (
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    unavailable?: boolean,
  ) => void;
  readTopic: (
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    stream: Stream,
    early: boolean,
  ) => Promise<void>;
  readProtoTopic: (
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    publications: AsyncIterable<TopicPublication<unknown>>,
    stream?: Stream,
  ) => Promise<void>;
  requestTopic: (
    target: Entry,
    attempt: Attempt,
    session: Session,
    topic: TopicBinding<unknown>,
  ) => void;
  /** Request every topic that is waiting to retry now, from its applied cursor. */
  resumeTopics: (target: Entry, attempt: Attempt) => void;
}

export function channelTopics(
  mark: ChannelManagerOptions["mark"],
  openProtoTopic?: ChannelManagerOptions["openProtoTopic"],
): ChannelTopics {
  function retryTopic(
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    unavailable = false,
  ) {
    const key = topic.definition.key ?? topic.definition.path;
    const session = attempt.session;
    const signal = attempt.controller.signal;
    if (signal.aborted || !session || target.topics.get(key) !== topic) return;
    if (topic.state.live || (topic.state.unavailable ?? false) !== unavailable)
      topic.set({ ...topic.state, live: false, unavailable });
    clearTimeout(topic.retry);
    topic.retry = setTimeout(() => {
      topic.retry = undefined;
      if (!signal.aborted && target.topics.get(key) === topic)
        requestTopic(target, attempt, session, topic);
    }, topic.delay);
    topic.delay = Math.min(TOPIC_RETRY_MAX_MS, topic.delay * 2);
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
    const key = topic.definition.key ?? path;
    if (signal.aborted || target.topics.get(key) !== topic) return stream.reset();
    topic.stream = stream;
    topic.staged = undefined;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const resumed = topic.state.cursor !== undefined;
    let catchingUp = true;
    let firstSnapshot = true;
    const timer = setTimeout(() => stream.reset(), TOPIC_CATCH_UP_MS);
    try {
      const { head, body } = await readChannelStream(stream, early);
      if (head.status === 503) return retryTopic(target, attempt, topic, true);
      if (head.status !== 200) throw new Error("Topic subscription refused.");
      for await (const input of readChannelEvents(body)) {
        if (signal.aborted || target.topics.get(key) !== topic || topic.stream !== stream) return;
        const frame = topic.definition.parse(input);
        topic.apply(frame, catchingUp);
        if (frame.kind === "snapshot" && firstSnapshot) {
          firstSnapshot = false;
          mark?.(target.environmentId, `first-snapshot:${name}`);
        }
        if (frame.kind === "caught-up" && catchingUp) {
          clearTimeout(timer);
          catchingUp = false;
          target.delay = CHANNEL_RETRY_MIN_MS;
          topic.delay = CHANNEL_RETRY_MIN_MS;
          mark?.(target.environmentId, `live:${name}`);
          if (resumed) mark?.(target.environmentId, "resumed");
        }
      }
      throw new Error("Topic subscription closed.");
    } finally {
      clearTimeout(timer);
      if (topic.stream === stream) topic.stream = undefined;
      stream.reset();
    }
  }

  async function readProtoTopic(
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    publications: AsyncIterable<TopicPublication<unknown>>,
    stream?: Stream,
  ) {
    const { signal } = attempt.controller;
    const path = topic.definition.path;
    const key = topic.definition.key ?? path;
    if (signal.aborted || target.topics.get(key) !== topic) {
      stream?.reset();
      return;
    }
    if (stream) topic.stream = stream;
    topic.staged = undefined;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const resumed = topic.state.cursor !== undefined;
    let catchingUp = true;
    let firstSnapshot = true;
    try {
      for await (const frame of publications) {
        if (signal.aborted || target.topics.get(key) !== topic) return;
        topic.apply(frame, catchingUp);
        if (frame.kind === "snapshot" && firstSnapshot) {
          firstSnapshot = false;
          mark?.(target.environmentId, `first-snapshot:${name}`);
        }
        if (frame.kind === "caught-up" && catchingUp) {
          catchingUp = false;
          target.delay = CHANNEL_RETRY_MIN_MS;
          topic.delay = CHANNEL_RETRY_MIN_MS;
          mark?.(target.environmentId, `live:${name}`);
          if (resumed) mark?.(target.environmentId, "resumed");
        }
      }
      retryTopic(target, attempt, topic, false);
    } catch (error) {
      if (signal.aborted || target.topics.get(key) !== topic) return;
      retryTopic(target, attempt, topic, error instanceof TopicUnavailable);
    } finally {
      if (stream) {
        if (topic.stream === stream) topic.stream = undefined;
        stream.reset();
      }
    }
  }

  function requestTopic(
    target: Entry,
    attempt: Attempt,
    session: Session,
    topic: TopicBinding<unknown>,
  ) {
    if (openProtoTopic) {
      const publications = openProtoTopic(
        session,
        topic.definition,
        topic.state.cursor,
        attempt.controller.signal,
      );
      if (publications) {
        void readProtoTopic(target, attempt, topic, publications);
        return;
      }
    }
    void openChannelStream(
      session,
      topic.definition.path,
      { priority: "metadata", compressible: true },
      {
        method: "POST",
        body: topic.definition.request?.(topic.state.cursor) ?? { cursor: topic.state.cursor },
      },
    )
      .then((stream) => readTopic(target, attempt, topic, stream, false))
      .catch(() => retryTopic(target, attempt, topic));
  }

  function resumeTopics(target: Entry, attempt: Attempt) {
    const { session } = attempt;
    if (!session || attempt.controller.signal.aborted) return;
    for (const topic of target.topics.values()) {
      if (topic.retry === undefined) continue;
      clearTimeout(topic.retry);
      topic.retry = undefined;
      requestTopic(target, attempt, session, topic);
    }
  }

  return { resumeTopics, readTopic, readProtoTopic, requestTopic, retryTopic };
}
