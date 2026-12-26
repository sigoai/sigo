import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi, type Mock } from "vitest";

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
  connectionFor: Mock<(service: URL, environmentId: string) => Mocks["connection"]>;
  reconnect: Mock<() => Promise<Mocks["connection"]>>;
  accessFor: Mock<(connection: Mocks["connection"]) => void>;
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
  connectionFor: vi.fn(),
  reconnect: vi.fn(),
  accessFor: vi.fn(),
}));
vi.mock("./computer-update-callout.tsx", () => ({ ComputerUpdateCallout: "Update" }));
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
  reconnectMobileEnvironment: mocks.reconnect,
  relayConnectionFor: mocks.connectionFor,
}));
vi.mock("./use-computers.ts", () => ({ useComputers: () => mocks.computers }));
vi.mock("./use-computer-removal.ts", () => ({
  useComputerRemoval: () => ({ removing: false, ask: undefined }),
}));
vi.mock("./use-computer.ts", () => ({
  useApprovalRequests: () => ({ approvals: [], readAt: 1 }),
  useComputerAccess: (connection: Mocks["connection"]) => {
    mocks.accessFor(connection);
    return {
      state: mocks.access,
      projection: undefined,
      banner: undefined,
      readAt: 1,
      reconnecting: false,
      retry: mocks.retryAccess,
    };
  },
  useComputerConnectionNotice: () => ({ interrupted: false }),
}));
vi.mock("./use-computer-layouts.ts", () => ({ useComputerLayouts: () => ({ views: {} }) }));
vi.mock("./approval-views.tsx", () => ({
  ApprovalRequests: "ApprovalRequests",
  WaitingForApproval: "WaitingForApproval",
}));
vi.mock("../environment/join.ts", () => ({ AccessRefused: class extends Error {} }));
vi.mock("./computer-screen.tsx", () => ({
  refusalMessages: { device_revoked: "This phone was removed." },
}));
vi.mock("./no-computer-guide.tsx", () => ({ NoComputerGuide: "NoComputerGuide" }));
vi.mock("./computer-directory-note.tsx", () => ({
  DirectoryNote: "DirectoryNote",
  DirectoryShape: "DirectoryShape",
}));
vi.mock("./computer-tree-section.tsx", () => ({ ComputerTreeSection: "ComputerTreeSection" }));
vi.mock("./use-new-space.ts", () => ({
  useNewSpace: () => ({ creating: false, create: vi.fn() }),
}));
vi.mock("./computer-section-header.tsx", () => ({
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
  mocks.connectionFor.mockReturnValue(mocks.connection);
  mocks.computers.computers = { environments: [{ id: "env-1", name: "MacBook", online: true }] };
  mocks.computers.failed = false;
  mocks.computers.checking = false;
  mocks.access = { kind: "waiting", waiting: { code: "123456", expiresAt: 60_000 } };
});

it("says that the list is old and that Try again reads it", () => {
  mocks.computers.failed = true;
  mocks.computers.checking = true;
  const { root, find } = mount();
  expect(find("type", "DirectoryNote")[0]?.props).toMatchObject({
    readAt: 1,
    failed: true,
    checking: true,
    onRetry: mocks.computers.retry,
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

it("reopens a refused computer only after a checked reconnect", async () => {
  mocks.access = { kind: "refused", reason: "device_revoked" };
  const { root, render, find } = mount();
  const refused = () => find("testID", "computer-refused-env-1")[0];
  expect(refused()?.props.children).toBe("This phone was removed.");

  mocks.reconnect.mockRejectedValueOnce(new Error("offline"));
  await act(async () => refused()?.props.action.onPress());
  expect(refused()?.props.children).toContain("Could not reach MacBook.");

  // The refused connection stays closed, so the page must follow the one that replaced it.
  const reopened = { id: "env-1", enableEnrollment: vi.fn() };
  mocks.reconnect.mockResolvedValueOnce(reopened);
  mocks.access = { kind: "waiting", waiting: { code: "654321", expiresAt: 60_000 } };
  await act(async () => refused()?.props.action.onPress());
  expect(mocks.accessFor).toHaveBeenLastCalledWith(reopened);
  expect(refused()).toBeUndefined();
  expect(find("type", "WaitingForApproval")).toHaveLength(1);

  mocks.access = { kind: "refused", reason: "not_in_account" };
  render();
  expect(refused()?.props.action).toBeUndefined();
  act(() => root.unmount());
});

it("says what happens to a request when the computer goes offline while it waits", () => {
  const { root, render, find } = mount();
  const interrupted = () => find("testID", "computer-approval-interrupted-env-1")[0];
  expect(interrupted()).toBeUndefined();

  mocks.computers.computers = { environments: [{ id: "env-1", name: "MacBook", online: false }] };
  mocks.access = { kind: "loading" };
  render();
  expect(interrupted()?.props.children).toBe(
    "MacBook went offline before it approved this phone. Turn it on and connect it to the internet. This phone then asks again with a new code.",
  );
  act(() => root.unmount());
});

it("shows an offline computer that this phone did not ask without a request notice", () => {
  mocks.computers.computers = { environments: [{ id: "env-1", name: "MacBook", online: false }] };
  mocks.access = { kind: "loading" };
  const { root, find } = mount();
  expect(find("testID", "computer-approval-interrupted-env-1")).toHaveLength(0);
  act(() => root.unmount());
});
