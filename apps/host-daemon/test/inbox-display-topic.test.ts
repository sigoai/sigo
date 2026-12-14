import type { InboxSource } from "@sigo/notifications/server";
import { readTopicFrames, topicBody } from "@sigo/relay/channel-client";
import { followOfflineInbox } from "@sigo/terminals/client";
import { NO_INBOX_MARK, type InboxEntry } from "@sigo/terminals/contract";
import { expect, it } from "vitest";

import { streamInboxDisplayTopic } from "../src/inbox-topic.ts";

it("replays a durable Inbox display cursor without sending prompts or fallback terminals", async () => {
  const reference = { environmentId: "computer", coreId: "core", address: "t7" };
  let entry: InboxEntry = {
    reference,
    title: "Before",
    createdAt: 0,
    group: "attention",
    state: "blocked",
    agent: "claude",
    kind: "question",
    message: "Private terminal prompt",
    cwd: "/private/project",
    progress: null,
    since: 0,
    turn: 0,
    parent: null,
    request: null,
    mark: NO_INBOX_MARK,
  };
  let invalidate = () => {};
  const source: InboxSource = {
    current: () => ({
      inbox: { entries: [entry], fallback: [{ reference, title: "Private terminal title" }] },
      resolve() {
        throw new Error("The display topic cannot resolve a request.");
      },
    }),
    subscribe(listener) {
      invalidate = listener;
      return () => undefined;
    },
  };
  const access = { active: () => true, watch: () => () => undefined };
  const first = streamInboxDisplayTopic(source, access);
  const frames = readTopicFrames(topicBody(first.body!));
  const opened = (await frames.next()).value;
  expect(opened?.kind).toBe("snapshot");
  if (!opened || opened.kind !== "snapshot") throw new Error("Missing Inbox display snapshot.");
  expect(JSON.stringify(opened.value)).not.toMatch(/Private|\/private/);
  expect((await frames.next()).value?.kind).toBe("caught-up");
  entry = { ...entry, title: "After", message: "Changed private prompt" };
  invalidate();
  expect((await frames.next()).value?.kind).toBe("changes");
  const lifetime = new AbortController();
  let refreshed: unknown;
  let receivedDelta = false;
  await followOfflineInbox(
    {
      async read() {
        return { value: opened.value, cursor: opened.cursor };
      },
      save(value, cursor) {
        expect(cursor.generation).toBe(opened.cursor.generation);
        expect(cursor.seq).toBeGreaterThan(opened.cursor.seq);
        refreshed = value;
        lifetime.abort();
      },
    },
    async function* ({ cursor }) {
      expect(cursor).toEqual(opened.cursor);
      const response = streamInboxDisplayTopic(source, access, cursor);
      for await (const bytes of topicBody(response.body!)) {
        receivedDelta ||= new TextDecoder().decode(bytes).includes('"kind":"changes"');
        yield bytes;
      }
    },
    lifetime.signal,
  );
  await frames.return(undefined);
  expect(receivedDelta).toBe(true);
  expect(refreshed).toMatchObject({ entries: [{ title: "After", cwd: "project" }] });
  expect(JSON.stringify(refreshed)).not.toContain("Changed private prompt");
});
