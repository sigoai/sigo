// The first page of the iPhone: what each row says, what a lost connection changes, and one chosen Space.
import type { AccountInboxStore } from "@sigo/environment/client";
import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry, TerminalInbox } from "@sigo/terminals/contract";
import {
  WORKSPACE_ERROR_CODES,
  type WorkspaceInboxAccessRequestItem,
} from "@sigo/workspaces/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatRow, chatStatus } from "../dev/gallery/chat-states.ts";
import { chatComputer, chatFull, type ChatComputer } from "../test/chat-computer.ts";
import { byTestID, press, shows, textOf } from "../test/chat-harness.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { computerSpacesStore, type ComputerRead } from "./computer-spaces-store.ts";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import { PersonSheetBody } from "./person-sheet.tsx";
import { TerminalsScreen, type TerminalsScreenProps } from "./terminals-screen.tsx";
import { terminalsSpaceStore } from "./terminals-space-store.ts";
import { useTerminals } from "./use-terminals.ts";

const fake = vi.hoisted(() => ({
  computer: undefined as ChatComputer | undefined,
  errorCode: undefined as string | undefined,
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Platform: { OS: "ios", Version: 26 },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {}, create: <T,>(styles: T) => styles, hairlineWidth: 0.5 },
  Text: "Text",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../page-header/page-stack.tsx", () => ({
  PageStack: ({
    header,
    children,
  }: {
    header: { leadingView: ReactNode };
    children: ReactNode;
  }) => (
    <>
      {header.leadingView}
      {children}
    </>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => fake.computer?.environment,
}));
vi.mock("../environment/relay-timing.tsx", () => ({ DevRelayTiming: () => null }));
vi.mock("../environment-api.ts", () => ({ markInboxEntry: vi.fn(async () => undefined) }));
vi.mock("../account/no-computer-guide.tsx", () => ({ NoComputerGuide: "NoComputerGuide" }));
vi.mock("@sigo/workspaces/headless", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  workspaceErrorCode: () => fake.errorCode,
}));
vi.mock("../workspaces/storekit-upgrade.ts", () => ({ planPurchase: undefined }));
vi.mock("./notify-offer.tsx", () => ({ NotifyOffer: () => null }));
vi.mock("../account/computer-access-body.tsx", () => ({
  ComputerAccessBody: "ComputerAccessBody",
}));
vi.mock("./computer-feeds.tsx", () => ({ ComputerFeeds: () => null }));
vi.mock("./space-menu.tsx", () => ({ useSpaceMenu: () => ({ item: undefined, sheet: null }) }));
vi.mock("./entry-menu.tsx", () => ({ EntryMenu: () => null }));
vi.mock("./quick-reply.tsx", () => ({ QuickReply: "QuickReply" }));
vi.mock("./waiting-answer.tsx", () => ({}));
vi.mock("./use-inbox-verification.ts", () => ({
  useVerification: () => ({
    verifying: false,
    notice: undefined,
    verify: vi.fn(),
    cancel: vi.fn(),
  }),
}));
vi.mock("../ui/patterns/request-card/OperationApprovalCard.tsx", () => ({
  OperationApprovalCard: "OperationApprovalCard",
}));
vi.mock("../ui/index.ts", async () => ({
  AgentMark: "AgentMark",
  Button: (await import("../ui/primitives/button/Button.tsx")).Button,
  Callout: "Text",
  ChoiceSheet: "ChoiceSheet",
  EmptyArt: "EmptyArt",
  Icon: "Icon",
  IconButton: "IconButton",
  PersonMark: "PersonMark",
  Sheet: "Sheet",
  SkeletonList: "SkeletonList",
  SpaceMark: "SpaceMark",
  StateMark: "StateMark",
  SwipeActions: "SwipeActions",
  TitleSwitcher: (await import("../ui/patterns/title-switcher/TitleSwitcher.tsx")).TitleSwitcher,
  useSheet: () => ({ present: vi.fn(), confirm: vi.fn(), cancel: vi.fn() }),
  useSheetWith: () => ({ controller: { cancel: vi.fn() }, subject: null, present: vi.fn() }),
}));

const NOW = Date.parse("2026-12-29T12:00:00Z");
const service = new URL("https://sigo.test");
const LINK = { publicKey: "", linkedAt: new Date(0), latencyMs: null, lastSeenAt: null };

function entry(terminalId: string, over: Partial<InboxEntry> = {}): InboxEntry {
  return {
    reference: { environmentId: "env", coreId: "core", terminalId },
    group: "active",
    state: "in_progress",
    title: terminalId,
    agent: "claude",
    kind: null,
    message: null,
    progress: null,
    since: NOW - 12 * 60_000,
    turn: 1,
    parent: null,
    cwd: null,
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...over,
  };
}

const asks = entry("asks", {
  group: "attention",
  state: "needs_you",
  message: "Move on to done?",
});
const rests = entry("rests", { group: "idle", state: "idle" });

function computer(entries: InboxEntry[], over: Partial<ComputerInbox> = {}): ComputerInbox {
  return {
    computer: {
      id: "env",
      name: "MacBook Pro",
      online: true,
      lastSeenAt: null,
    },
    inbox: { entries, fallback: null },
    connected: true,
    refused: undefined,
    ...over,
  };
}

const layout = {
  version: 1,
  value: {
    spaces: ["asks", "works"].map((id) => ({
      id,
      name: id === "asks" ? "sigo" : "shop-web",
      tabs: [
        { id: `tab-${id}`, root: { id: `pane-${id}`, type: "block", content: { terminal: id } } },
      ],
    })),
  },
};

let renderer: Root;

/** The page as the home gives it what it shows. */
function Page(props: Omit<TerminalsScreenProps, "terminals">) {
  const { inboxes, computers = [], computersState } = props;
  const terminals = useTerminals({
    inboxes,
    computers,
    computersState,
    people: props.workspaceItems ?? [],
    waitingCount: props.workspaceWaiting?.count ?? 0,
    notifications: props.workspaceNotifications ?? [],
    readAt: NOW - 2 * 60_000,
    followed: new Set(["env"]),
    now: NOW,
  });
  return <TerminalsScreen {...props} terminals={terminals} />;
}

async function open(
  inboxes: ComputerInbox[],
  over: Partial<TerminalsScreenProps> = {},
  view?: object,
): Promise<Root> {
  const client = createTestQueryClient();
  if (view)
    computerSpacesStore.setState({
      env: {
        kind: "ready",
        directory: { cores: [{ coreId: "core", name: "default", terminals: [] }] },
        layouts: [view],
        failedCoreIds: new Set(),
        loading: false,
        trouble: undefined,
        retry: () => undefined,
      } as unknown as ComputerRead,
    });
  renderer = createRoot({ textComponentTypes: ["Text"] });
  await render(
    <QueryClientProvider client={client}>
      <Page
        service={service}
        inboxes={inboxes}
        feed={{ connectionToken: () => Symbol() } as unknown as AccountInboxStore<TerminalInbox>}
        live
        computersState={{ loaded: true, failed: false, onRetry: vi.fn() }}
        onRetry={vi.fn()}
        openTerminal={vi.fn()}
        onPlaces={vi.fn()}
        split
        onNew={vi.fn()}
        initialVerification={undefined}
        foreground={undefined}
        computers={inboxes.map((inbox) => ({ ...inbox.computer, ...LINK }))}
        networkEpoch={0}
        onOpenChanges={vi.fn()}
        {...over}
      />
    </QueryClientProvider>,
  );
  return renderer;
}

const render = (node: ReactElement) =>
  act(async () => {
    renderer.render(node);
    await vi.advanceTimersByTimeAsync(1);
  });

const row = (terminalId: string) => byTestID(renderer, `inbox-entry-env-${terminalId}`);
const drawn = (type: string) => renderer.container.queryAll((node) => node.type === type);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  fake.computer = chatComputer(
    chatFull(chatStatus({ phase: { case: "working", value: { line: "Reading the diff" } } }), [
      chatRow({ id: "1", kind: { case: "reply", value: { text: "Done before" } } }),
    ]),
  );
});
afterEach(() => {
  act(() => renderer.unmount());
  terminalsSpaceStore.setState({ chosen: undefined });
  computerSpacesStore.setState({}, true);
  vi.useRealTimers();
});

describe("TerminalsScreen", () => {
  it("says for each agent where it is and for how long, in one line", async () => {
    await open([computer([asks, entry("works"), rests])], {}, layout);
    expect(row("asks").props.accessibilityLabel).toBe("asks, needs you, sigo, 12m ago");
    expect(row("works").props.accessibilityLabel).toBe("works, working, shop-web");
    expect(drawn("StateMark")).toHaveLength(1);
    // What an agent says or asks is read inside it, so the list follows no chat. Idle is folded.
    expect(textOf(row("asks"))).not.toContain("Move on");
    expect(shows(renderer, "inbox-entry-env-rests")).toBe(false);
    expect(fake.computer?.watching()).toEqual([]);
    await press(renderer, "Idle, 1");
    expect(shows(renderer, "inbox-entry-env-rests")).toBe(true);
  });

  it("has its headings and rows side by side, so that a row can slide to another group", async () => {
    await open([computer([asks, entry("works")])], {}, layout);
    const places = drawn("AnimatedView").map(
      (node) => node.queryAll(({ props }) => props.testID !== undefined)[0]?.props.testID,
    );
    expect(places).toEqual([
      "terminals-group-attention",
      "inbox-entry-env-asks-swipe",
      "terminals-group-active",
      "inbox-entry-env-works-swipe",
    ]);
  });

  it("names the Bot that looks after an agent in the place of its Space", async () => {
    const avatar = { seed: 1, tone: 1 as const };
    const loan = { botId: "b", botName: "Iris", avatar, answering: false };
    await open([computer([{ ...entry("works"), loan }])], {}, layout);
    expect(row("works").props.accessibilityLabel).toBe("works, working, Lent to Iris");
    expect(textOf(row("works"))).toContain("Lent to Iris");
    expect(drawn("SpaceMark")).toEqual([]);
  });

  it("keeps an agent of an offline computer in its group, gray and without a dot, and opens it", async () => {
    const failure = { disconnectedAt: NOW - 60_000 };
    const openTerminal = vi.fn();
    const feed = { connectionToken: () => undefined } as never;
    await open(
      [
        computer([asks], { connected: false, failure }),
        { ...computer([]), computer: { id: "b", name: "b", online: true, lastSeenAt: null } },
      ],
      { openTerminal, feed },
    );
    expect(shows(renderer, "terminals-group-attention")).toBe(true);
    expect(row("asks").props.accessibilityLabel).toBe("asks, offline");
    expect(shows(renderer, "row-needs-you")).toBe(false);
    expect(shows(renderer, "terminals-note")).toBe(false);
    await press(renderer, "asks, offline");
    expect(openTerminal).toHaveBeenCalledWith(asks.reference, "asks", undefined);
  });

  it("says how old the page is while the phone has no connection, and nothing moves, but its rows open", async () => {
    const openTerminal = vi.fn();
    await open(
      [computer([asks, entry("works")], { connected: false, failure: { disconnectedAt: 1 } })],
      {
        computersState: { loaded: true, failed: true, onRetry: vi.fn() },
        openTerminal,
        feed: { connectionToken: () => undefined } as never,
      },
    );
    expect(textOf(byTestID(renderer, "terminals-note"))).toBe(
      "No connection. This is from 2 minutes ago.",
    );
    expect(drawn("StateMark")).toEqual([]);
    expect(textOf(renderer.container)).not.toContain("Offline");
    expect(fake.computer?.watching()).toEqual([]);
    await press(renderer, "works, working");
    expect(openTerminal).toHaveBeenCalledWith(entry("works").reference, "works", undefined);
  });

  it("says that the rows are from the last time until their computer answers, and still opens them", async () => {
    const old = computer([asks, entry("works")], { connected: false });
    const openTerminal = vi.fn();
    const onRetry = vi.fn();
    const feed = { connectionToken: () => undefined } as never;
    await open([old], { openTerminal, onRetry, feed });
    const says = () => shows(renderer, "terminals-switcher-updating");
    expect(says()).toBe(false);
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    expect(says()).toBe(true);
    expect(drawn("StateMark")).toEqual([]);
    // Its computer cannot check yet what it waits for, so its page opens at once.
    act(() => void row("asks").props.onPress());
    expect(openTerminal).toHaveBeenCalledWith(asks.reference, "asks", undefined);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(textOf(byTestID(renderer, "terminals-note"))).toBe(
      "MacBook Pro has not answered yet. Sigo keeps trying.",
    );
    await press(renderer, "Try again");
    expect(onRetry).toHaveBeenCalledWith("env");
  });

  it("does not wait for a computer that the phone does not connect to by itself", async () => {
    const other = { id: "b", name: "b", online: true, lastSeenAt: null };
    await open([computer([asks]), { ...computer([], { connected: false }), computer: other }]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(shows(renderer, "terminals-switcher-updating")).toBe(false);
    expect(shows(renderer, "terminals-note")).toBe(false);
  });

  it("has only what needs the person and unread results in bold", async () => {
    const mark = { ...asks.mark, read: true };
    const done = { group: "done", state: "idle" } as const;
    await open([
      computer([asks, entry("works"), entry("fresh", done), entry("seen", { ...done, mark })]),
    ]);
    const bold = (id: string) =>
      row(id).queryAll(
        ({ type, props }) =>
          type === "Text" && String(props["className"]).includes("font-semibold"),
      ).length > 0;
    expect(["asks", "works", "fresh", "seen"].map(bold)).toEqual([true, false, true, false]);
  });

  it("shows one Space, and says when another one needs you", async () => {
    terminalsSpaceStore.setState({ chosen: JSON.stringify(["env", "core", "works"]) });
    await open([computer([asks, entry("works")])], {}, layout);
    expect(shows(renderer, "inbox-entry-env-asks")).toBe(false);
    // The rows leave out the name that the bar says.
    expect(drawn("SpaceMark")).toEqual([]);
    expect(byTestID(renderer, "terminals-switcher").props.accessibilityLabel).toBe(
      "shop-web, something needs you in another Space, choose a Space",
    );
    expect(shows(renderer, "terminals-switcher-waits")).toBe(true);
  });

  it("does not ask from another Space of a computer that is out of reach", async () => {
    terminalsSpaceStore.setState({ chosen: JSON.stringify(["env", "core", "works"]) });
    const failure = { disconnectedAt: NOW - 60_000 };
    await open([computer([asks, entry("works")], { connected: false, failure })], {}, layout);
    expect(shows(renderer, "terminals-switcher-waits")).toBe(false);
  });

  it("has shapes while no computer has answered, and a way on after ten seconds", async () => {
    const onRetry = vi.fn();
    await open([computer([], { inbox: undefined, connected: false })], { onRetry });
    expect(shows(renderer, "terminals-retry")).toBe(false);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    await press(renderer, "Try again");
    expect(onRetry).toHaveBeenCalledWith("env");
  });

  it("shows in its place what the only computer needs before it opens", async () => {
    computerSpacesStore.setState({
      env: { kind: "waiting", layouts: [], failedCoreIds: new Set(), loading: false } as never,
    });
    await open([computer([], { inbox: undefined, connected: false })]);
    expect(drawn("ComputerAccessBody")).toHaveLength(1);
    expect(shows(renderer, "terminals-blank")).toBe(false);
  });

  it("says that nothing runs once every computer has answered", async () => {
    await open([computer([])]);
    expect(textOf(byTestID(renderer, "terminals-blank"))).toContain("Nothing is running");
  });
});

describe("the sheet of a person", () => {
  const item: WorkspaceInboxAccessRequestItem = {
    kind: "access_request",
    id: "request-1",
    workspace: { id: "w", name: "Design Crit", color: "tile-1" } as never,
    requester: { accountId: "ken", name: "Ken", email: "ken@example.com" },
    message: null,
    createdAt: NOW - 9 * 60_000,
  };

  it("approves as a Guest when the person cannot join as a Member", async () => {
    fake.errorCode = WORKSPACE_ERROR_CODES.joinLimitReached;
    const onApproveAccessRequest = vi
      .fn<WorkspaceInboxHandlers["onApproveAccessRequest"]>()
      .mockRejectedValueOnce(new Error("limit"))
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    renderer = createRoot({ textComponentTypes: ["Text"] });
    await render(
      <PersonSheetBody
        item={item}
        handlers={{ onApproveAccessRequest } as unknown as WorkspaceInboxHandlers}
        now={NOW}
        onClose={onClose}
      />,
    );
    expect(textOf(renderer.container)).toContain("Let Ken into Design Crit?");
    await press(renderer, "Approve");
    expect(onApproveAccessRequest).toHaveBeenLastCalledWith(item, "member");
    expect(onClose).not.toHaveBeenCalled();
    await press(renderer, "Approve as Guest");
    expect(onApproveAccessRequest).toHaveBeenLastCalledWith(item, "guest");
    expect(onClose).toHaveBeenCalled();
  });
});
