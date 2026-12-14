import { type TerminalReference } from "@sigo/terminals/contract";

import {
  type ConversationEntry,
  type ConversationResume,
  type ConversationsResponse,
} from "../contract.ts";
import { conversationDisplayMessages, projectConversationDisplay } from "../offline-display.ts";
import { type ConversationFeed } from "./claude-feed.ts";
import { openQuestion, type AskedQuestion } from "./conversation-channel-answer.ts";
import type {
  ConversationChannelSessionOptions,
  FeedCallbacks,
} from "./conversation-channel-session-types.ts";
import type { ConversationReplays } from "./conversation-replay.ts";
import { chunkWithinBudget } from "./frame-budget.ts";

interface OpeningOptions {
  options: ConversationChannelSessionOptions;
  references: Map<number, TerminalReference>;
  lifetime: AbortController;
  feeds: Map<number, ConversationFeed>;
  opening: { has(id: number): boolean };
  latestCount: number;
  notStartedPollMs: number;
  send: (frame: ConversationsResponse) => void;
  stopFeed: (id: number) => void;
  /** Kept up to date with the entries the subscription is sent, which an answer checks against. */
  asks: Map<number, AskedQuestion | undefined>;
}
export async function startConversationFeed(
  deps: OpeningOptions,
  id: number,
  start: (feed: FeedCallbacks) => Promise<ConversationFeed>,
  resume?: ConversationResume,
): Promise<void> {
  const {
    options,
    references,
    lifetime,
    feeds,
    opening,
    latestCount,
    notStartedPollMs,
    send,
    stopFeed,
    asks,
  } = deps;
  let unreadable = false;
  const reference = references.get(id);
  // The transcript is already live while the feed reads its initial settings.
  const early: ConversationEntry[][] = [];
  let replay: ReturnType<ConversationReplays["open"]> | undefined;
  let display: { id: string; replay: ReturnType<ConversationReplays["open"]> } | undefined;
  const displayRequest = resume?.display;
  function sendEntries(entries: ConversationEntry[]) {
    asks.set(id, openQuestion(asks.get(id), entries));
    if (display && displayRequest) {
      const projected = conversationDisplayMessages(entries, displayRequest.mode);
      if (projected.length > 0) {
        const change = display.replay.advance(projected);
        if (change)
          send({
            id,
            op: "display",
            value: projectConversationDisplay(display.id, projected, displayRequest.mode),
            ...change,
          });
      }
    }
    const update = replay?.advance(entries);
    if (replay && !update) return;
    send({ id, op: "entries", entries, ...update });
  }
  const feed = await start({
    type: (text) =>
      (reference && options.send?.(reference, text, lifetime.signal)) ??
      Promise.resolve("forbidden"),
    latestCount,
    pollMs: notStartedPollMs,
    onEntries: (entries) => {
      for (const chunk of chunkWithinBudget(entries)) {
        if (feeds.has(id)) sendEntries(chunk);
        else if (opening.has(id)) early.push(chunk);
      }
    },
    onConfig: (options) => {
      if (feeds.has(id)) send({ id, op: "config", options: [...options] });
    },
    onUnreadable: () => {
      unreadable = true;
      if (!feeds.has(id)) return;
      stopFeed(id);
      send({ id, op: "unavailable", reason: "unreadable_transcript" });
    },
  });
  if (lifetime.signal.aborted || !opening.has(id)) return feed.stop();
  if (feed.unreadable || unreadable) {
    feed.stop();
    return send({ id, op: "unavailable", reason: "unreadable_transcript" });
  }
  feeds.set(id, feed);
  const { conversationId, entries, more } = feed.opening;
  asks.set(id, openQuestion(undefined, entries));
  const config = feed.config?.() ?? [];
  if (options.replay && reference && resume)
    replay = options.replay.streams.open(
      options.replay.scope,
      reference,
      conversationId,
      entries,
      more,
      resume.cursor,
    );
  if (options.replay && reference && displayRequest) {
    const projected = conversationDisplayMessages(entries, displayRequest.mode);
    const next = options.replay.streams.open(
      JSON.stringify([options.replay.scope, "display", displayRequest.mode]),
      reference,
      conversationId,
      projected,
      more,
      displayRequest.cursor,
    );
    display = { id: conversationId, replay: next };
    send({
      id,
      op: "display",
      value: projectConversationDisplay(conversationId, next.entries, displayRequest.mode),
      cursor: next.cursor,
      ...(next.from && { from: next.from }),
    });
  }
  send({
    id,
    op: "opened",
    conversationId,
    entries: [...(replay?.entries ?? entries)],
    ...(replay && { cursor: replay.cursor, ...(replay.from && { from: replay.from }) }),
    ...(more && { more }),
    ...(feed.refusesImages && { images: false as const }),
    ...(config.length > 0 && { configFollows: true as const }),
  });
  if (config.length > 0) send({ id, op: "config", options: [...config] });
  for (const chunk of early) sendEntries(chunk);
  early.length = 0;
}
