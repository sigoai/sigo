import type { OutgoingMessage } from "@sigo/bots/contract";
import { act, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { botOutgoing, forgetBotOutgoing } from "../bots/bot-outgoing-storage.ts";
import type { DesktopHost } from "./desktop-host.ts";
import { DesktopKeptMessages } from "./desktop-kept-messages.tsx";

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

test("native knows how many messages a sign-out deletes, for every Bot", () => {
  const reportKeptMessages = vi.fn();
  const desktopHost = { serviceOrigin: new URL(origin), client: { reportKeptMessages } };
  const iris = botOutgoing(origin, "env-1", "iris");
  iris.add(message("one"));
  render(<DesktopKeptMessages desktopHost={desktopHost as unknown as DesktopHost} />);
  expect(reportKeptMessages.mock.calls).toEqual([[1]]);

  act(() => botOutgoing(origin, "env-2", "nova").add(message("two")));
  expect(reportKeptMessages).toHaveBeenLastCalledWith(2);

  act(() => {
    iris.arrived("one", { seq: 1, conversationId: "main" });
    forgetBotOutgoing({ kind: "environment", origin, environmentId: "env-2" });
  });
  expect(reportKeptMessages).toHaveBeenLastCalledWith(0);
});
