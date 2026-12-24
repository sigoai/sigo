import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

interface Mocks {
  computers: {
    computers: unknown;
    readAt: number;
    failed: boolean;
    checking: boolean;
    retry(): void;
  };
  access: Record<string, unknown>;
  retryAccess(): void;
  connection: { id: string; enableEnrollment(): void };
  cancelApproval(): Promise<void>;
}

const mocks = vi.hoisted((): Mocks => ({
  computers: {
    computers: undefined,
    readAt: 1,
    failed: false,
    checking: false,
    retry: vi.fn(),
  },
  access: { kind: "waiting", waiting: { code: "123456", expiresAt: 60_000 } },
  retryAccess: vi.fn(),
  connection: { id: "env-1", enableEnrollment: vi.fn() },
  cancelApproval: vi.fn(async () => undefined),
}));
vi.mock("react-native", () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: "View",
}));
vi.mock("@sigo/state/react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useStore: () => new Set(),
}));
vi.mock("../ui/index.ts", () => ({
  Callout: "Callout",
  PullRefreshControl: "PullRefreshControl",
  SkeletonList: "SkeletonList",
}));
vi.mock("../environment-api.ts", () => ({ cancelApproval: mocks.cancelApproval }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone" }),
}));
vi.mock("../environment/relay.ts", () => ({
  isMobileForegroundComputer: () => true,
  mobileChannelDemand: {},
  relayConnectionFor: () => mocks.connection,
}));
vi.mock("./use-computers.ts", () => ({ useComputers: () => mocks.computers }));
vi.mock("./use-computer-removal.ts", () => ({
  useComputerRemoval: () => ({ removing: false, ask: undefined }),
}));
vi.mock("./use-computer.ts", () => ({
  useApprovalRequests: () => ({ approvals: [], readAt: 1 }),
  useComputerAccess: () => ({
    state: mocks.access,
    projection: undefined,
    banner: undefined,
    readAt: 1,
    reconnecting: false,
    retry: mocks.retryAccess,
  }),
  useComputerConnectionNotice: () => ({ interrupted: false }),
}));
vi.mock("./use-computer-layouts.ts", () => ({ useComputerLayouts: () => ({ views: {} }) }));
vi.mock("./approval-views.tsx", () => ({
  ApprovalRequests: "ApprovalRequests",
  WaitingForApproval: "WaitingForApproval",
}));
vi.mock("./computer-screen.tsx", () => ({
  ComputerUpdateCallout: "ComputerUpdateCallout",
  refusalMessages: { device_revoked: "This phone was removed." },
}));
vi.mock("./no-computer-guide.tsx", () => ({ NoComputerGuide: "NoComputerGuide" }));
vi.mock("./space-list.tsx", () => ({ SpaceListSectionContent: "SpaceListSectionContent" }));
vi.mock("./spaces-computer-section-header.tsx", () => ({
  ComputerSectionHeader: "ComputerSectionHeader",
}));
vi.mock("./spaces-scroll.tsx", () => ({ SpacesScrollView: "SpacesScrollView" }));

import { SpacesHome } from "./spaces-home.tsx";

const props = {
  service: new URL("https://api.sigo.sh"),
  accountName: "Mei",
  inboxes: [],
  active: true,
  onConfirmDevice: vi.fn(),
  onOpenSpace: vi.fn(),
  onOpenTerminal: vi.fn(),
  onExpired: vi.fn(),
} satisfies ComponentProps<typeof SpacesHome>;

function mount() {
  const root = createRoot({ textComponentTypes: ["Callout"] });
  const render = () => act(() => root.render(<SpacesHome {...props} />));
  render();
  const find = (key: "testID" | "type", value: string) =>
    root.container.queryAll((node) =>
      key === "type" ? node.type === value : node.props.testID === value,
    );
  return { root, render, find };
}

beforeEach(() => {
  mocks.computers.computers = { environments: [{ id: "env-1", name: "MacBook", online: true }] };
  mocks.computers.failed = false;
  mocks.computers.checking = false;
  mocks.access = { kind: "waiting", waiting: { code: "123456", expiresAt: 60_000 } };
});

it("shows that Retry is reading the computer list again", () => {
  mocks.computers.failed = true;
  mocks.computers.checking = true;
  const { root, find } = mount();
  expect(find("testID", "spaces-computers-failed")[0]?.props.action).toMatchObject({
    label: "Retry",
    loading: true,
  });
  act(() => root.unmount());
});

it("replaces a cancelled approval request with its outcome and a way to ask again", async () => {
  const { root, render, find } = mount();
  const cancelled = () => find("testID", "computer-approval-cancelled-env-1")[0];
  await act(async () => find("type", "WaitingForApproval")[0]?.props.onCancel());
  expect(mocks.cancelApproval).toHaveBeenCalledTimes(1);
  expect(find("type", "WaitingForApproval")).toHaveLength(0);
  expect(cancelled()?.props.children).toBe(
    "Request cancelled. This phone still needs approval to open MacBook.",
  );

  // The stopped connection may report a failure: the outcome still explains it, without a second Retry.
  mocks.access = { kind: "failed" };
  render();
  expect(cancelled()).toBeDefined();
  expect(find("testID", "computer-failed-env-1")).toHaveLength(0);

  act(() => cancelled()?.props.action.onPress());
  expect(mocks.connection.enableEnrollment).toHaveBeenCalledTimes(1);
  expect(mocks.retryAccess).toHaveBeenCalledTimes(1);
  expect(cancelled()).toBeUndefined();
  act(() => root.unmount());
});
