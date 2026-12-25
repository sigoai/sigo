import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import type { InboxEntry, TerminalDirectory } from "@sigo/terminals/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

const { backHandlers } = vi.hoisted(() => ({ backHandlers: [] as (() => boolean)[] }));

vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: vi.fn((_event: string, handler: () => boolean) => {
      backHandlers.push(handler);
      return { remove: vi.fn() };
    }),
  },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#8B93FF",
    fg: "#FFFFFF",
    fgSubtle: "#888888",
    line: "#545458",
    lineHair: "#545458",
    fillKey: "#222222",
    fillKeyActive: "#333333",
    surfaceCard: "#1C1C1E",
    surfaceTerminal: "#0B0B0D",
    statusAttention: "#FF453A",
    statusAttentionRing: "#FF453A",
    statusActive: "#FF9F0A",
    statusDone: "#30D158",
    statusIdle: "#888888",
  }),
}));

vi.mock("../ui/index.ts", () => ({
  Callout: "Callout",
  EmptyState: "EmptyState",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  SkeletonList: "SkeletonList",
  Spinner: "Spinner",
  StatusDot: "StatusDot",
  statusColor: (status: string) =>
    status === "attention"
      ? "statusAttention"
      : status === "active"
        ? "statusActive"
        : status === "done"
          ? "statusDone"
          : "statusIdle",
}));

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { SpaceDetail } from "./space-detail.tsx";

const directory: TerminalDirectory = {
  environmentId: "env-a",
  name: "MacBook Pro",
  cores: [
    {
      coreId: "core-a",
      name: "default",
      terminals: [
        { terminalId: "t1", name: "claude", title: "claude", state: "live", cwd: "/Users/me/sigo" },
        { terminalId: "t2", name: "zsh", title: "zsh", state: "live", cwd: "/Users/me/sigo" },
        { terminalId: "t3", name: "codex", title: "codex", state: "live", cwd: "/Users/me/sigo" },
      ],
    },
  ],
};

const layout: LayoutView = {
  version: 2,
  value: {
    spaces: [
      {
        id: "sp-main",
        name: "sigo-13",
        tabs: [
          {
            id: "tab-split",
            name: "SIGO-13 wrap-up",
            root: {
              id: "row-1",
              type: "row",
              children: [
                {
                  id: "p1",
                  type: "block",
                  size: { weight: 1.25 },
                  content: { terminal: "t1" },
                },
                {
                  id: "p2",
                  type: "block",
                  size: { weight: 1 },
                  content: { terminal: "t2" },
                },
              ],
            },
          },
          {
            id: "tab-single",
            name: "Review MR 769",
            root: {
              id: "p3",
              type: "block",
              content: { terminal: "t3" },
            },
          },
        ],
      },
    ],
  },
};

const space: ComputerSpace = {
  coreId: "core-a",
  spaceId: "sp-main",
  name: "sigo-13",
  core: undefined,
  nested: false,
  repository: {
    commonDir: "/Users/me/sigo/.git",
    path: "/Users/me/sigo.worktrees/sigo-13",
    branch: "feat/sigo-13-component-library",
    behind: undefined,
    linked: true,
    worktrees: [],
  },
};

const attentionEntry: InboxEntry = {
  reference: { environmentId: "env-a", coreId: "core-a", terminalId: "t1" },
  createdAt: 1,
  group: "attention",
  state: "needs_you",
  title: "claude",
  agent: "claude",
  kind: "question",
  message: "Ready to tick acceptance?",
  progress: null,
  since: Date.now() - 4 * 60_000,
  turn: 1,
  parent: null,
  cwd: "/Users/me/sigo",
  request: null,
  mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
};

const inboxes: ComputerInbox[] = [
  {
    computer: { id: "env-a", name: "MacBook Pro", online: true },
    connected: true,
    refused: undefined,
    inbox: { entries: [attentionEntry], fallback: null },
  },
];

describe("SpaceDetail (IOSSpaceDetail)", () => {
  it("renders tab chips, switches between split and single tabs, and shows live thumbnails", () => {
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <SpaceDetail
          space={space}
          computerName="MacBook Pro"
          directory={directory}
          layout={layout}
          inboxes={inboxes}
          previews={{ "core-a:t1": "pnpm check passed", "core-a:t3": "Reviewing auth.ts" }}
          loading={false}
          failed={false}
          active
          onRetry={() => undefined}
          onOpenTerminal={() => undefined}
        />,
      ),
    );

    expect(
      renderer.container.queryAll((node) => node.props?.testID === "space-tab-chip-tab-split"),
    ).toHaveLength(1);
    expect(
      renderer.container.queryAll((node) => node.props?.testID === "space-pane-t1"),
    ).toHaveLength(1);
    expect(
      renderer.container.queryAll((node) => node.props?.testID === "space-pane-t2"),
    ).toHaveLength(1);

    const allText = renderer.container
      .queryAll((node) => node.type === "Text")
      .flatMap((node) => node.children)
      .join(" ");
    expect(allText).toContain("pnpm check passed");
    expect(allText).toContain("Waiting for reply · 4m");

    const singleChip = renderer.container.queryAll(
      (node) => node.props?.testID === "space-tab-chip-tab-single",
    )[0];
    act(() => singleChip?.props.onPress?.());

    expect(
      renderer.container.queryAll((node) => node.props?.testID === "space-pane-t3"),
    ).toHaveLength(1);
    expect(
      renderer.container.queryAll((node) => node.props?.testID === "space-pane-t1"),
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("shows the pane name to sighted users and screen readers while keeping terminal status", () => {
    const namedLayout = structuredClone(layout);
    const root = namedLayout.value!.spaces[0]!.tabs[0]!.root;
    const paneName = "构建与交付检查 🛠️🚀".repeat(4);
    root.children![0]!.title = paneName;
    const renderer = createRoot({ textComponentTypes: ["Text"] });

    act(() =>
      renderer.render(
        <SpaceDetail
          space={space}
          computerName="MacBook Pro"
          directory={directory}
          layout={namedLayout}
          inboxes={inboxes}
          loading={false}
          failed={false}
          active
          onRetry={() => undefined}
          onOpenTerminal={() => undefined}
        />,
      ),
    );

    const pane = renderer.container.queryAll(
      (element) => element.props.testID === "space-pane-t1",
    )[0]!;
    expect(pane.props.accessibilityLabel).toBe(`${paneName}, waiting for reply`);
    expect(
      pane.queryAll((element) => element.type === "Text" && element.props.children === paneName)[0]
        ?.props.numberOfLines,
    ).toBe(1);
    expect(pane.queryAll((element) => element.type === "StatusDot")[0]?.props.status).toBe(
      "attention",
    );

    act(() => renderer.unmount());
  });

  it("opens a live pane with cwd folder and computer name", () => {
    const onOpenTerminal = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <SpaceDetail
          space={space}
          computerName="MacBook Pro"
          directory={directory}
          layout={layout}
          inboxes={inboxes}
          loading={false}
          failed={false}
          active
          onRetry={() => undefined}
          onOpenTerminal={onOpenTerminal}
        />,
      ),
    );
    const pane = renderer.container.queryAll(
      (element) => element.props?.testID === "space-pane-t1",
    )[0];
    act(() => pane?.props.onPress?.());
    expect(onOpenTerminal).toHaveBeenCalledWith(
      { environmentId: "env-a", coreId: "core-a", terminalId: "t1" },
      "claude",
      { folder: "sigo", computer: "MacBook Pro" },
    );
    act(() => renderer.unmount());
  });

  it("invokes onAddTerminal for the active tab and displays errors without auto-retrying", () => {
    const onAddTerminal = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text", "Callout"] });
    act(() =>
      renderer.render(
        <SpaceDetail
          space={space}
          computerName="MacBook Pro"
          directory={directory}
          layout={layout}
          loading={false}
          failed={false}
          active
          createError="Could not add a terminal right now."
          onAddTerminal={onAddTerminal}
          onRetry={() => undefined}
          onOpenTerminal={() => undefined}
        />,
      ),
    );
    const addButton = renderer.container.queryAll(
      (element) => element.props?.testID === "space-add-terminal",
    )[0];
    act(() => addButton?.props.onPress?.());
    expect(onAddTerminal).toHaveBeenCalledWith("tab-split");
    expect(
      renderer.container.queryAll(
        (element) => element.props?.testID === "space-add-terminal-error",
      ),
    ).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it("handles Android hardware back and keeps the inline back button at least 44pt tall when embedded", () => {
    const onBack = vi.fn();
    const renderer = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      renderer.render(
        <SpaceDetail
          space={space}
          directory={directory}
          layout={layout}
          loading={false}
          failed={false}
          active
          showInlineHeader
          onRetry={() => undefined}
          onBack={onBack}
          onOpenTerminal={() => undefined}
        />,
      ),
    );
    const handler = backHandlers.at(-1);
    expect(handler).toBeDefined();
    let consumed = false;
    act(() => {
      consumed = handler?.() ?? false;
    });
    expect(consumed).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);

    const back = renderer.container.queryAll(
      (element) => element.props?.accessibilityLabel === "Back to Computers",
    )[0];
    expect(back).toBeDefined();
    const style = Array.isArray(back?.props.style)
      ? Object.assign({}, ...back.props.style)
      : back?.props.style;
    expect(style).toMatchObject({ minHeight: 44 });
    act(() => renderer.unmount());
  });
});
