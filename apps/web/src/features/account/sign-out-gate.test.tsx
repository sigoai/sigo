import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useContext } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { botOutgoing, forgetBotOutgoing } from "../bots/bot-outgoing-storage.ts";
import { SignOutGate } from "./sign-out-gate.tsx";
import { SignOutContext } from "./sign-out.ts";

const SERVICE = "https://relay.example.com";
const finishSignOut = vi.hoisted(() => vi.fn(async () => []));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => async () => undefined,
  useSearch: () => ({ service: "https://relay.example.com" }),
}));
vi.mock("./sign-out.ts", async (original) => ({
  ...(await original<typeof import("./sign-out.ts")>()),
  finishSignOut,
}));

function SignOut() {
  const start = useContext(SignOutContext);
  return (
    <button type="button" onClick={() => start?.(new URL(SERVICE), () => undefined)}>
      Leave
    </button>
  );
}
const open = () =>
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <SignOutGate>
        <SignOut />
      </SignOutGate>
    </QueryClientProvider>,
  );
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  forgetBotOutgoing({ kind: "service", origin: SERVICE });
  localStorage.clear();
  finishSignOut.mockClear();
});

test("signing out asks nothing while this browser keeps no message", async () => {
  open();
  press("Leave");
  await waitFor(() => expect(finishSignOut).toHaveBeenCalledOnce());
});

test("signing out says first that the messages that wait in this browser are deleted", async () => {
  botOutgoing(SERVICE, "env-mac", "iris").add({
    operationId: "op",
    conversationId: "iris",
    opensConversation: false,
    text: "退款怎么算?",
    attachments: [],
    afterSeq: 0,
    wantedAt: 1,
    progress: { state: "waiting" },
  });
  open();
  press("Leave");
  const question = await screen.findByRole("alertdialog", { name: "Sign out?" });
  expect(question).toHaveTextContent("1 message that waits in this browser is deleted.");
  press("Cancel");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(finishSignOut).not.toHaveBeenCalled();

  press("Leave");
  await screen.findByRole("alertdialog");
  press("Sign out");
  await waitFor(() => expect(finishSignOut).toHaveBeenCalledOnce());
});
