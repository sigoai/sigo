import { expect, test, vi } from "vitest";

import { deferred } from "../../testing/deferred.ts";
import { createInboxFeed } from "./inbox-feed.ts";

const client = vi.hoisted(() => ({
  channel: vi.fn(),
  retainInbox: vi.fn(),
  prewarm: vi.fn(),
}));
vi.mock("../environment/environment-context.ts", () => ({
  resolveEnvironmentSession: () => ({ client }),
}));

test("disposing a feed releases demand even while a shared channel is still opening", async () => {
  const release = vi.fn();
  const opening = deferred<{ followInbox: () => void }>();
  client.retainInbox.mockReturnValue(release);
  client.channel.mockReturnValue(opening.promise);
  const feed = createInboxFeed(new URL("https://service.example"));
  feed.sync([{ id: "mac", name: "Mac", online: true }]);
  feed.resume();
  await vi.waitFor(() => expect(client.channel).toHaveBeenCalledTimes(1));
  feed.dispose();
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  const followInbox = vi.fn();
  opening.resolve({ followInbox });
  await Promise.resolve();
  expect(followInbox).not.toHaveBeenCalled();
});
