import { AccountApi } from "@sigo/accounts/client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { Alert } from "react-native";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ access: { kind: "loading" } as Record<string, unknown> }));

vi.mock("./computer-update-callout.tsx", () => ({ ComputerUpdateCallout: "Update" }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios" },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("@sigo/state/react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useStore: () => new Set(),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../ui/index.ts", () => ({
  ActionMenu: "ActionMenu",
  Callout: "Callout",
  Icon: "Icon",
  MIN_HIT_TARGET: 44,
  PullRefreshControl: "PullRefreshControl",
  SkeletonList: "SkeletonList",
}));
vi.mock("./account-api.ts", async () => {
  const client = await import("@sigo/accounts/client");
  return {
    AccountSessionExpired: client.AccountSessionExpired,
    accountApi: (service: URL) => new AccountApi(service, { bearer: () => "session" }),
  };
});
vi.mock("../environment-api.ts", () => ({ cancelApproval: vi.fn() }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone" }),
}));
vi.mock("../environment/relay.ts", () => ({
  isMobileForegroundComputer: () => true,
  mobileChannelDemand: {},
  relayConnectionFor: (_service: URL, id: string) => ({ id }),
}));
vi.mock("./use-computer.ts", () => ({
  useApprovalRequests: () => ({ approvals: [], readAt: 1 }),
  useComputerAccess: () => ({
    state: mocks.access,
    projection: undefined,
    banner: undefined,
    readAt: 1,
    reconnecting: false,
    retry: vi.fn(),
  }),
  useComputerConnectionNotice: () => ({ interrupted: false }),
}));
vi.mock("./use-computer-layouts.ts", () => ({ useComputerLayouts: () => ({ views: {} }) }));
vi.mock("./approval-views.tsx", () => ({
  ApprovalRequests: "ApprovalRequests",
  WaitingForApproval: "WaitingForApproval",
}));
vi.mock("./computer-screen.tsx", () => ({
  refusalMessages: {},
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

const BODY = "It leaves your account. Everything on it stays, and signing in there adds it again.";
const FAILED = "It was not removed. Check your network, then try again.";

function computer(
  id: string,
  name: string,
  online: boolean,
  generation = "2f1c3a52-6a0e-4f53-9d0b-0c8f3f7f1a11",
) {
  return {
    id,
    name,
    publicKey: "k".repeat(87),
    linkedAt: "2026-12-01T00:00:00.000Z",
    online,
    latencyMs: null,
    lastSeenAt: null,
    generation,
  };
}

/** The Account Service as the phone sees it: its list, and what it answers to a DELETE. */
let listed: ReturnType<typeof computer>[];
let answer: () => Response | Promise<Response>;
let deletes: { path: string; ifMatch: string | null }[];

beforeEach(() => {
  mocks.access = { kind: "loading" };
  listed = [computer("env-mac", "MacBook Pro", true), computer("env-vps", "vps-tokyo", false)];
  deletes = [];
  answer = () => {
    listed = listed.filter(({ id }) => id !== "env-vps");
    return new Response(null, { status: 204 });
  };
  vi.mocked(Alert.alert).mockClear();
  vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
    if (init?.method !== "DELETE") return Response.json({ quota: 5, environments: listed });
    deletes.push({
      path: new URL(input).pathname + new URL(input).search,
      ifMatch: new Headers(init.headers).get("If-Match"),
    });
    return answer();
  });
});
let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  vi.unstubAllGlobals();
});

/** Waits for an assertion while React applies the updates of the requests in between. */
const eventually = (assertion: () => void) =>
  vi.waitFor(async () => {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
    assertion();
  });

async function mount() {
  const root = createRoot({ textComponentTypes: ["Text", "Callout"] });
  const client = createTestQueryClient();
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpacesHome {...props} />
      </QueryClientProvider>,
    ),
  );
  unmount = () => act(() => root.unmount());
  const byId = (testID: string) =>
    root.container.queryAll((node) => node.props.testID === testID)[0];
  await eventually(() => expect(byId("computer-section-env-mac")).toBeDefined());
  return { byId, menu: () => byId("computer-header-env-vps-more") };
}

type AlertButton = { text: string; style?: string; onPress?: () => void };
function lastAlert() {
  const call = vi.mocked(Alert.alert).mock.lastCall;
  const buttons = (call?.[2] ?? []) as AlertButton[];
  return {
    title: call?.[0],
    message: call?.[1],
    labels: buttons.map(({ text }) => text),
    press: (label: string) =>
      act(async () => buttons.find(({ text }) => text === label)?.onPress?.()),
  };
}
const alerts = (count: number) =>
  eventually(() => expect(Alert.alert).toHaveBeenCalledTimes(count));

it("offers Remove on an offline computer and not on an online one", async () => {
  const { byId, menu } = await mount();
  expect(menu()?.props).toMatchObject({
    accessibilityLabel: "More for vps-tokyo",
    actions: [{ label: "Remove\u2026", tone: "destructive" }],
  });
  expect(byId("computer-header-env-mac-more")).toBeUndefined();
});

it("offers Remove on an offline computer that still shows its last known Spaces", async () => {
  mocks.access = { kind: "ready", directory: { cores: [] } };
  const { byId, menu } = await mount();
  expect(menu()).toBeDefined();
  expect(byId("computer-header-env-mac-more")).toBeUndefined();
});

it("removes the computer from the page once the alert is confirmed", async () => {
  const { byId, menu } = await mount();
  act(() => menu()?.props.onAction("remove"));
  expect(lastAlert()).toMatchObject({
    title: "Remove vps-tokyo?",
    message: BODY,
    labels: ["Cancel", "Remove"],
  });
  expect(deletes).toEqual([]);

  await lastAlert().press("Remove");
  await eventually(() => expect(byId("computer-section-env-vps")).toBeUndefined());
  expect(deletes).toEqual([
    {
      path: "/v1/account/environments/env-vps?when=offline",
      ifMatch: '"2f1c3a52-6a0e-4f53-9d0b-0c8f3f7f1a11"',
    },
  ]);
  expect(byId("computer-section-env-mac")).toBeDefined();
  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

it("keeps a computer that came back online while the alert was open", async () => {
  const { byId, menu } = await mount();
  act(() => menu()?.props.onAction("remove"));
  listed = [computer("env-mac", "MacBook Pro", true), computer("env-vps", "vps-tokyo", true)];
  // The Service refuses the condition that the request carries.
  answer = () => Response.json({ error: "link_changed" }, { status: 412 });
  await lastAlert().press("Remove");
  await alerts(2);
  expect(lastAlert()).toMatchObject({
    message: "vps-tokyo came back online just now, so it was not removed.",
    labels: ["Close"],
  });
  await eventually(() => expect(menu()).toBeUndefined());
  expect(byId("computer-section-env-vps")).toBeDefined();
});

it("keeps a computer whose link changed at the Service", async () => {
  answer = () => Response.json({ error: "link_changed" }, { status: 412 });
  const { byId, menu } = await mount();
  act(() => menu()?.props.onAction("remove"));
  await lastAlert().press("Remove");
  await alerts(2);
  expect(lastAlert()).toMatchObject({
    message: "vps-tokyo came back online just now, so it was not removed.",
    labels: ["Close"],
  });
  expect(byId("computer-section-env-vps")).toBeDefined();
});

it("explains a pending disconnect and removes on the next try", async () => {
  const succeed = answer;
  answer = () => Response.json({ error: "unlink_pending" }, { status: 503 });
  const { byId, menu } = await mount();
  act(() => menu()?.props.onAction("remove"));
  await lastAlert().press("Remove");
  await alerts(2);
  expect(lastAlert()).toMatchObject({
    title: "Remove vps-tokyo?",
    message: `${BODY}\n\nvps-tokyo is still signing off. Try again in a minute.`,
    labels: ["Cancel", "Remove"],
  });
  answer = succeed;
  await lastAlert().press("Remove");
  await eventually(() => expect(byId("computer-section-env-vps")).toBeUndefined());
});

it("explains a network failure and offers another try", async () => {
  const { byId, menu } = await mount();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Network request failed")));
  act(() => menu()?.props.onAction("remove"));
  await lastAlert().press("Remove");
  await alerts(2);
  expect(lastAlert()).toMatchObject({
    message: `${BODY}\n\n${FAILED}`,
    labels: ["Cancel", "Remove"],
  });
  expect(byId("computer-section-env-vps")).toBeDefined();
});
