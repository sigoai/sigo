import { createTestQueryClient } from "@sigo/state/testing";
import type { WorkspacesApi } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { botOutgoing, forgetBotOutgoing } from "../bots/bot-outgoing-storage.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { DesktopHostContext } from "../desktop-host/use-desktop-host.ts";
import { WorkspaceNoAccessRequest } from "./workspace-no-access.tsx";

const SERVICE = new URL("https://relay.example.com");

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: "/workspaces/w1", searchStr: "" }),
}));
vi.mock("../account/account-transport.ts", async (original) => ({
  ...(await original<typeof import("../account/account-transport.ts")>()),
  useAccountScope: () => ({ service: new URL("https://relay.example.com") }),
}));
vi.mock("../account/account-session.ts", async (original) => ({
  ...(await original<typeof import("../account/account-session.ts")>()),
  useBrowserAccountSession: () => ({ data: { user: { email: "ada@example.com" } } }),
}));
vi.mock("./workspace-lark-verification.tsx", () => ({
  useLarkVerification: () => ({ action: { isPending: false, isError: false } }),
}));
vi.mock("@sigo/workspaces/headless", async (original) => ({
  ...(await original<typeof import("@sigo/workspaces/headless")>()),
  useAccessRequestStatus: () => ({ data: { status: "none" }, refetch: vi.fn() }),
  useCreateAccessRequest: () => ({ isPending: false, error: null }),
  useWithdrawAccessRequest: () => ({ isPending: false }),
}));

beforeEach(() => {
  forgetBotOutgoing({ kind: "service", origin: SERVICE.origin });
  localStorage.clear();
});

function open() {
  const signOut = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <DesktopHostContext value={{ signOut } as unknown as DesktopHost}>
        <WorkspaceNoAccessRequest
          api={{} as WorkspacesApi}
          target={{ kind: "workspace", workspaceId: "w1" }}
          onAccessGranted={vi.fn()}
        />
      </DesktopHostContext>
    </QueryClientProvider>,
  );
  return signOut;
}
const switchAccount = () => fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

test("on Desktop, another account asks nothing while no message is kept", async () => {
  const signOut = open();
  switchAccount();
  await waitFor(() => expect(signOut).toHaveBeenCalledWith(SERVICE.origin));
});

test("on Desktop, another account says first that the messages that wait on this Mac are deleted", async () => {
  botOutgoing(SERVICE.origin, "env-mac", "iris").add({
    operationId: "op",
    conversationId: "iris",
    opensConversation: false,
    text: "Hello",
    attachments: [],
    afterSeq: 0,
    wantedAt: 1,
    progress: { state: "waiting" },
  });
  const signOut = open();
  switchAccount();
  const question = await screen.findByRole("alertdialog", { name: "Sign out?" });
  expect(question).toHaveTextContent("1 message that waits on this Mac is deleted.");
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(signOut).not.toHaveBeenCalled();

  switchAccount();
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});
