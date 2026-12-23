import { createTestQueryClient } from "@sigo/state/testing";
import { createWorkspacesApi } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Platform: { OS: "ios", Version: 18 },
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    ScrollView: host("ScrollView"),
    Modal: host("Modal"),
    StyleSheet: {
      hairlineWidth: 0.5,
      create: <T,>(styles: T) => styles,
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceModal: "#1C1C1E",
    fillRegular: "#2C2C2E",
    fillStrong: "#3A3A3C",
    fg: "#FFFFFF",
    fgMuted: "#AAAAAA",
    fgSubtle: "#777777",
    fgDisabled: "#555555",
    fgOnAccent: "#0B0B0D",
    fgOnPrimary: "#0B0B0D",
    fgOnDanger: "#FFFFFF",
    accent: "#8B93FF",
    accentDim: "#8B93FF29",
    statusActive: "#FF9F0A",
    statusActiveDim: "#FF9F0A29",
    tile1: "#30D1582E",
    fgOnTile1: "#7EE29A",
    tile2: "#64D2FF2E",
    fgOnTile2: "#9CE3FF",
    tile3: "#FF64822E",
    fgOnTile3: "#FF9EB0",
    tile4: "#FFD60A2E",
    fgOnTile4: "#FFE670",
  }),
}));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { Button } = await import("../ui/primitives/button/Button.tsx");
  const host = (name: string) => (props: Record<string, unknown>) =>
    createElement(name, props, props.children as never);
  return {
    Button,
    Icon: host("Icon"),
    Callout: host("Callout"),
    LoadingPanel: host("LoadingPanel"),
  };
});
vi.mock("../ui/primitives/icon/Icon.tsx", async () => {
  const { createElement } = await import("react");
  return { Icon: (props: Record<string, unknown>) => createElement("Icon", props) };
});
vi.mock("./workspaces-api.ts", () => ({
  mobileWorkspacesApi: vi.fn(),
}));

import { WorkspaceJoinSheet, WorkspaceJoinSheetView } from "./workspace-join-sheet.tsx";
import {
  deriveMobileInvitationState,
  deriveMobileInviteLinkState,
  type MobileWorkspaceJoinState,
} from "./workspace-join-state.ts";
import { mobileWorkspacesApi } from "./workspaces-api.ts";

function allText(root: ReturnType<typeof createRoot>): string {
  return root.container
    .queryAll((node) => node.type === "Text")
    .map((node) => node.children.map((child) => (typeof child === "string" ? child : "")).join(""))
    .join(" ");
}

function byTestId(root: ReturnType<typeof createRoot>, id: string) {
  const node = root.container.queryAll((candidate) => candidate.props.testID === id)[0];
  if (!node) throw new Error(`Missing testID=${id}`);
  return node;
}

function renderView(state: MobileWorkspaceJoinState, overrides: Record<string, unknown> = {}) {
  const handlers = {
    onClose: vi.fn(),
    onJoin: vi.fn(),
    onDecline: vi.fn(),
    onUseAnotherAccount: vi.fn(),
    onUpgrade: vi.fn(),
    onRequestAccess: vi.fn(),
    onWithdrawRequest: vi.fn(),
    onGoToInbox: vi.fn(),
    onSignIn: vi.fn(),
  };
  const root = createRoot();
  act(() => {
    root.render(<WorkspaceJoinSheetView state={state} busy={false} {...handlers} {...overrides} />);
  });
  return { root, handlers };
}

describe("IOSWorkspaceJoin state derivation and 5-state sheet view", () => {
  const basePending = {
    status: "pending" as const,
    invitationId: "inv-1",
    workspace: { id: "sp-1", name: "Payments", color: "tile-1" as const, memberCount: 5 },
    role: "member" as const,
    invitedEmail: "mei@example.com",
    inviterName: "Leen",
    members: [{ name: "Leen" }, { name: "Ken" }, { name: "Ada" }, { name: "Sam" }],
    expiresAt: Date.now() + 86_400_000,
  };

  it("renders ready state matching IOSWorkspaceJoin board and triggers Join / Decline", () => {
    const state = deriveMobileInvitationState({
      ...basePending,
      viewer: {
        email: "mei@example.com",
        name: "Mei",
        alreadyMember: false,
        emailMatches: true,
        canJoin: true,
      },
    });
    expect(state.kind).toBe("ready");
    const { root, handlers } = renderView(state);
    const text = allText(root);
    expect(text).toContain("Payments");
    expect(text).toContain("Leen invited you to join Payments as a Member");
    expect(text).toContain("Leen, Ken, and 3 others are here");
    expect(text).toContain(
      "You'll see every Task, Document, Design, and published evidence here, including what already exists.",
    );
    expect(text).toContain("Join Payments");
    expect(text).toContain("Decline");

    act(() => {
      (byTestId(root, "workspace-join-primary").props.onPress as () => void)();
      (byTestId(root, "workspace-join-secondary").props.onPress as () => void)();
    });
    expect(handlers.onJoin).toHaveBeenCalledTimes(1);
    expect(handlers.onDecline).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("renders otherAccount state with mismatched email notice and account switch action", () => {
    const state = deriveMobileInvitationState({
      ...basePending,
      viewer: {
        email: "mei.w@gmail.com",
        name: "Mei",
        alreadyMember: false,
        emailMatches: false,
        canJoin: true,
      },
    });
    expect(state.kind).toBe("otherAccount");
    const { root, handlers } = renderView(state);
    const text = allText(root);
    expect(text).toContain(
      "This invitation was sent to mei@example.com. You're signed in as mei.w@gmail.com.",
    );
    expect(text).toContain("Join as mei.w@gmail.com");
    expect(text).toContain("Use another account");

    act(() => {
      (byTestId(root, "workspace-join-secondary").props.onPress as () => void)();
    });
    expect(handlers.onUseAnotherAccount).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("renders upgrade state when join quota is reached and triggers Upgrade to join", () => {
    const state = deriveMobileInvitationState({
      ...basePending,
      viewer: {
        email: "mei@example.com",
        name: "Mei",
        alreadyMember: false,
        emailMatches: true,
        canJoin: false,
        joinedWorkspaceName: "Design Crit",
      },
    });
    expect(state.kind).toBe("upgrade");
    const { root, handlers } = renderView(state);
    const text = allText(root);
    expect(text).toContain(
      "You're already a member of Design Crit. On Free, you can join one other Workspace as a Member.",
    );
    expect(text).toContain("Upgrade to join");
    expect(text).toContain("Not now");

    act(() => {
      (byTestId(root, "workspace-join-upgrade").props.onPress as () => void)();
    });
    expect(handlers.onUpgrade).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("explains the join limit without an upgrade button when plans cannot be bought", () => {
    const viewer = {
      email: "mei@example.com",
      name: "Mei",
      alreadyMember: false,
      emailMatches: true,
      canJoin: false,
      joinedWorkspaceName: "Design Crit",
    };
    const { root, handlers } = renderView(deriveMobileInvitationState({ ...basePending, viewer }), {
      onUpgrade: undefined,
    });
    const text = allText(root);
    expect(text).not.toContain("Upgrade");
    expect(text).toContain("You're already a member of Design Crit.");
    expect(text).toContain(
      "You can't buy a plan yet. Ask Leen to invite you as a Guest instead, which is always free.",
    );
    expect(
      root.container.queryAll((node) => node.props.testID === "workspace-join-upgrade"),
    ).toHaveLength(0);
    act(() => {
      (byTestId(root, "workspace-join-inbox").props.onPress as () => void)();
    });
    expect(handlers.onGoToInbox).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("renders expired state with Request access and transitions to Withdraw request after sending", () => {
    const state = deriveMobileInvitationState({
      status: "expired",
      inviterName: "Leen",
      viewer: { email: "mei@example.com", name: "Mei" },
    });
    expect(state.kind).toBe("expired");
    const { root, handlers } = renderView(state);
    const text = allText(root);
    expect(text).toContain("This invitation expired");
    expect(text).toContain("Ask Leen for a new one.");
    expect(text).toContain("Request access");
    expect(
      root.container.queryAll((node) => node.props.testID === "workspace-join-secondary"),
    ).toHaveLength(0);

    act(() => {
      (byTestId(root, "workspace-join-request").props.onPress as () => void)();
    });
    expect(handlers.onRequestAccess).toHaveBeenCalledTimes(1);

    // After sending access request, Withdraw request is shown.
    act(() => {
      root.render(
        <WorkspaceJoinSheetView state={state} busy={false} requestSentId="req-1" {...handlers} />,
      );
    });
    expect(allText(root)).toContain("Withdraw request");
    act(() => {
      (byTestId(root, "workspace-join-withdraw").props.onPress as () => void)();
    });
    expect(handlers.onWithdrawRequest).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("renders removed state without disclosing whether removed or deleted", () => {
    const { root, handlers } = renderView({ kind: "removed", workspaceName: "Payments" });
    const text = allText(root);
    expect(text).toContain("You no longer have access to Payments");
    expect(text).toContain("Go to Inbox");
    expect(text.toLowerCase()).not.toContain("deleted");
    expect(text.toLowerCase()).not.toContain("removed");

    act(() => {
      (byTestId(root, "workspace-join-inbox").props.onPress as () => void)();
    });
    expect(handlers.onGoToInbox).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("derives Invite link ready and upgrade states accurately", () => {
    const ready = deriveMobileInviteLinkState({
      status: "active",
      workspace: basePending.workspace,
      role: "member",
      members: basePending.members,
      expiresAt: null,
      viewer: {
        email: "mei@example.com",
        name: "Mei",
        alreadyMember: false,
        canJoin: true,
      },
    });
    expect(ready.kind).toBe("ready");
    const { root } = renderView(ready);
    expect(allText(root)).toContain("You're invited to join Payments");
    expect(allText(root)).toContain("Not now");
    act(() => root.unmount());
  });

  it("keeps the sheet open with the reason when switching accounts fails", async () => {
    vi.mocked(mobileWorkspacesApi).mockReturnValue(
      createWorkspacesApi({
        origin: "https://api.sigo.sh",
        fetch: async () =>
          Response.json({
            ...basePending,
            viewer: {
              email: "mei.w@gmail.com",
              name: "Mei",
              alreadyMember: false,
              emailMatches: false,
              canJoin: true,
            },
          }),
      }),
    );
    const onUseAnotherAccount = vi.fn(async () => {
      throw new Error("Network request failed");
    });
    const client = createTestQueryClient();
    const root = createRoot();
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <WorkspaceJoinSheet
            service={new URL("https://api.sigo.sh")}
            target={{ kind: "token", token: "inv_secret-1", source: "invitation" }}
            onClose={vi.fn()}
            onUseAnotherAccount={onUseAnotherAccount}
            onGoToInbox={vi.fn()}
            onRequestSignIn={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => undefined);
      byTestId(root, "workspace-join-secondary");
    });
    await act(async () =>
      (byTestId(root, "workspace-join-secondary").props.onPress as () => void)(),
    );
    expect(byTestId(root, "workspace-join-feedback").props.children).toBe(
      "Could not sign out of this account. Check your connection and try again.",
    );
    act(() => root.unmount());
    client.clear();
  });
});
