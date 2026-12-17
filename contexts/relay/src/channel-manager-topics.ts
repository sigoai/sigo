import {
  CHANNEL_RETRY_MIN_MS,
  type Attempt,
  type ChannelManagerOptions,
  type Entry,
  type TopicBinding,
} from "./channel-manager-state.ts";
import { TopicUnavailable } from "./topic-stream.ts";
import type { TopicPublication } from "./topic.ts";

const TOPIC_CATCH_UP_MS = 15_000;
const TOPIC_RETRY_MAX_MS = 5_000;

type OpenPublications = (signal: AbortSignal) => AsyncIterable<TopicPublication<unknown>>;

interface ChannelTopics {
  /** Subscribe on the live session, and again after each interruption. */
  requestTopic: (target: Entry, attempt: Attempt, topic: TopicBinding<unknown>) => void;
  /** Read the stream that the Environment pushed for the early topic. */
  readEarlyTopic: (
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    open: OpenPublications,
  ) => void;
  /** Request every topic that is waiting to retry now, from its applied cursor. */
  resumeTopics: (target: Entry, attempt: Attempt) => void;
}

function isCurrent(target: Entry, attempt: Attempt, topic: TopicBinding<unknown>) {
  return !attempt.controller.signal.aborted && target.topics.get(topic.definition.key) === topic;
}

export function channelTopics(mark: ChannelManagerOptions["mark"]): ChannelTopics {
  function retryTopic(
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    unavailable: boolean,
  ) {
    if (!isCurrent(target, attempt, topic)) return;
    if (topic.state.live || (topic.state.unavailable ?? false) !== unavailable)
      topic.set({ ...topic.state, live: false, unavailable });
    clearTimeout(topic.retry);
    topic.retry = setTimeout(() => {
      topic.retry = undefined;
      if (isCurrent(target, attempt, topic)) requestTopic(target, attempt, topic);
    }, topic.delay);
    topic.delay = Math.min(TOPIC_RETRY_MAX_MS, topic.delay * 2);
  }

  async function readTopic(
    target: Entry,
    attempt: Attempt,
    topic: TopicBinding<unknown>,
    open: OpenPublications,
  ) {
    if (!isCurrent(target, attempt, topic)) return;
    const reading = new AbortController();
    const { name } = topic.definition;
    topic.reading = reading;
    topic.staged = undefined;
    const resumed = topic.state.cursor !== undefined;
    let catchingUp = true;
    let firstSnapshot = true;
    let unavailable = false;
    const timer = setTimeout(
      () => reading.abort(new Error("Topic catch-up timed out.")),
      TOPIC_CATCH_UP_MS,
    );
    try {
      const signal = AbortSignal.any([attempt.controller.signal, reading.signal]);
      for await (const frame of open(signal)) {
        if (signal.aborted) break;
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
    } catch (error) {
      unavailable = error instanceof TopicUnavailable;
    } finally {
      clearTimeout(timer);
      reading.abort();
      if (topic.reading === reading) topic.reading = undefined;
    }
    retryTopic(target, attempt, topic, unavailable);
  }

  function requestTopic(target: Entry, attempt: Attempt, topic: TopicBinding<unknown>) {
    const { session } = attempt;
    if (!session) return;
    void readTopic(target, attempt, topic, (signal) =>
      topic.definition.open(session, topic.state.cursor, signal),
    );
  }

  function resumeTopics(target: Entry, attempt: Attempt) {
    if (!attempt.session || attempt.controller.signal.aborted) return;
    for (const topic of target.topics.values()) {
      if (topic.retry === undefined) continue;
      clearTimeout(topic.retry);
      topic.retry = undefined;
      requestTopic(target, attempt, topic);
    }
  }

  return {
    requestTopic,
    resumeTopics,
    readEarlyTopic: (target, attempt, topic, open) => void readTopic(target, attempt, topic, open),
  };
}
