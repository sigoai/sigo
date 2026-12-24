import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxRequest, TerminalReference } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { InboxConnectionChanged } from "../environment/connection.ts";

const api = vi.hoisted(() => ({
  previewInboxRequest: vi.fn(async (): Promise<object> => ({
    status: "current",
    tail: [],
    agent: null,
  })),
  replyInboxRequest: vi.fn(),
}));
vi.mock("../environment-api.ts", () => api);
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: () => ({ id: "env-1" }) }));

import { useQuickReply } from "./use-quick-reply.ts";

const reference: TerminalReference = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
const request: InboxRequest = { reference, createdAt: 1, turn: 1, blockedAt: 1 };

async function settle(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    check();
  });
}

async function renderReply(token: () => symbol | undefined) {
  const latest: { current?: ReturnType<typeof useQuickReply> } = {};
  function Harness() {
    const reply = useQuickReply(
      new URL("https://relay.example"),
      reference,
      request,
      vi.fn(),
      true,
      token,
    );
    useEffect(() => void (latest.current = reply));
    return null;
  }
  const client = createTestQueryClient();
  const root = createRoot();
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
  return {
    latest: () => latest.current!,
    close() {
      act(() => root.unmount());
      client.clear();
    },
  };
}

it("shows the question that the agent asks now when a reply comes too late for the last one", async () => {
  const asks = (command: string) => ({
    status: "current",
    tail: [],
    agent: null,
    permission: { question: "Run this command?", command, options: [{ key: "1", text: "Yes" }] },
  });
  api.previewInboxRequest.mockResolvedValueOnce(asks("first"));
  api.previewInboxRequest.mockResolvedValueOnce(asks("second"));
  api.replyInboxRequest.mockResolvedValueOnce({ status: "superseded", agent: null, handler: null });
  const token = Symbol("connection");
  const { latest, close } = await renderReply(() => token);
  await settle(() =>
    expect(latest().view).toMatchObject({ kind: "current", permission: { command: "first" } }),
  );
  await act(async () => latest().reply({ kind: "key", key: "1" }));
  await settle(() =>
    expect(latest().view).toMatchObject({ kind: "current", permission: { command: "second" } }),
  );
  expect(latest().askedAgain).toBe(true);
  close();
  api.replyInboxRequest.mockClear();
});

it("says that nothing was sent when the connection is gone before or during a reply", async () => {
  let token: symbol | undefined;
  const { latest, close } = await renderReply(() => token);

  // No connection to send on.
  await act(async () => latest().reply({ kind: "key", key: "1" }));
  expect(api.replyInboxRequest).not.toHaveBeenCalled();
  expect(latest().notSent).toBe(true);

  // Reconnected and sent: the message goes away.
  token = Symbol("connection");
  api.replyInboxRequest.mockResolvedValueOnce({ status: "sent", agent: null });
  await act(async () => latest().reply({ kind: "key", key: "1" }));
  // A reply is ignored while another is on its way, so the first has to settle before the next press.
  await settle(() => {
    expect(api.replyInboxRequest).toHaveBeenCalledTimes(1);
    expect(latest().sending).toBe(false);
  });
  expect(latest().notSent).toBe(false);

  // The connection changed while the reply was leaving.
  api.replyInboxRequest.mockRejectedValueOnce(new InboxConnectionChanged());
  await act(async () => latest().reply({ kind: "key", key: "1" }));
  await settle(() => expect(latest().notSent).toBe(true));
  expect(latest().unconfirmed).toBe(false);
  close();
});
