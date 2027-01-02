import { accountQueryKeys } from "@sigo/accounts/headless";
import type { OutgoingMessage } from "@sigo/bots/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { botOutgoing, forgetBotOutgoing } from "../bots/bot-outgoing-storage.ts";
import type { DesktopHost } from "./desktop-host.ts";
import { DesktopKeptMessages } from "./desktop-kept-messages.tsx";

const sends = vi.hoisted(() => vi.fn());
vi.mock("../bots/use-kept-messages.ts", () => ({ useKeptMessages: sends }));

const origin = "https://api.example.com";

const message = (operationId: string): OutgoingMessage => ({
  operationId,
  conversationId: "main",
  opensConversation: false,
  text: "Hello",
  attachments: [],
  afterSeq: 0,
  wantedAt: Date.now(),
  progress: { state: "waiting" },
});

beforeEach(() => forgetBotOutgoing({ kind: "service", origin }));

test("every page of Desktop sends what this Mac keeps, and native knows how many a sign-out deletes", () => {
  const reportKeptMessages = vi.fn();
  const onSendKeptMessages = () => () => {};
  const client = { reportKeptMessages, onSendKeptMessages };
  const desktopHost = { serviceOrigin: new URL(origin), client };
  const iris = botOutgoing(origin, "env-1", "iris");
  iris.add(message("one"));
  const cache = createTestQueryClient();
  cache.setQueryData(accountQueryKeys.environments(origin), {
    environments: [{ id: "env-2", online: false }],
  });
  render(
    <QueryClientProvider client={cache}>
      <DesktopKeptMessages desktopHost={desktopHost as unknown as DesktopHost} />
    </QueryClientProvider>,
  );
  expect(reportKeptMessages.mock.calls).toEqual([[1]]);
  // They go whatever page is in front, also to this computer when no account knows it.
  expect(sends).toHaveBeenLastCalledWith(expect.objectContaining({ host: true }), [
    { id: "env-2", online: false },
    { id: "env-1", online: true },
  ]);

  act(() => botOutgoing(origin, "env-2", "nova").add(message("two")));
  expect(reportKeptMessages).toHaveBeenLastCalledWith(2);

  act(() => {
    iris.arrived("one", { seq: 1, conversationId: "main" });
    forgetBotOutgoing({ kind: "environment", origin, environmentId: "env-2" });
  });
  expect(reportKeptMessages).toHaveBeenLastCalledWith(0);
});

test("a page that nobody sees looks for its computer again when native asks it to", async () => {
  let ask = () => {};
  const client = {
    reportKeptMessages: vi.fn(),
    onSendKeptMessages: (listener: () => void) => {
      ask = listener;
      return () => {};
    },
  };
  const desktopHost = { serviceOrigin: new URL(origin), client };
  botOutgoing(origin, "env-2", "nova").add(message("one"));
  const cache = createTestQueryClient();
  const refetch = vi.spyOn(cache.getQueryCache(), "notify");
  cache.setQueryData(accountQueryKeys.environments(origin), {
    environments: [{ id: "env-2", online: false }],
  });
  render(
    <QueryClientProvider client={cache}>
      <DesktopKeptMessages desktopHost={desktopHost as unknown as DesktopHost} />
    </QueryClientProvider>,
  );
  const fetches = () =>
    refetch.mock.calls.filter(
      ([event]) => event.type === "updated" && event.action.type === "fetch",
    ).length;
  const before = fetches();
  act(() => ask());
  await vi.waitFor(() => expect(fetches()).toBe(before + 1));
});
