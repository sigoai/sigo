import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { AccountInboxContext, type AccountInbox } from "../inbox/account-inbox.ts";
import { botOutgoing } from "./bot-outgoing-storage.ts";
import { DeleteBot } from "./delete-bot.tsx";
import { iris } from "./testing/iris.ts";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

test("a Bot that is deleted in the sidebar takes the messages with it that only this browser has", async () => {
  const service = new URL("https://api.example.com");
  const bot = { ...iris, environmentId: "env-1" };
  const outgoing = botOutgoing(service.origin, "env-1", bot.id);
  outgoing.add({
    operationId: "op",
    conversationId: "main",
    opensConversation: false,
    text: "Hello",
    attachments: [],
    afterSeq: 0,
    wantedAt: 1,
    progress: { state: "waiting" },
  });
  const inbox = {
    clientFor: () => ({
      target: { via: "relay", service, environmentId: "env-1" },
      connectedRpc: createFakeRpcClient(() => ({ deleted: true, botId: bot.id })),
    }),
  } as unknown as AccountInbox;
  const onClose = vi.fn();
  render(
    <AccountInboxContext value={inbox}>
      <DeleteBot bot={bot} selected={false} onClose={onClose} />
    </AccountInboxContext>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete Bot" }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(outgoing.store.getState().messages).toEqual([]);
});
