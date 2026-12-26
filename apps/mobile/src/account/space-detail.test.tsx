import type { ComputerSpace, LayoutView } from "@sigo/layout/client";
import type { InboxEntry, TerminalDirectory } from "@sigo/terminals/contract";
import { act, type ComponentProps } from "react";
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
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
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
  AgentMark: "AgentMark",
  Callout: "Callout",
  Card: "Card",
  EmptyState: "EmptyState",
  FormScrollView: "FormScrollView",
  Icon: "Icon",
  SkeletonList: "SkeletonList",
  StateMark: "StateMark",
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
  home: "/Users/me",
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

function show(props: Partial<ComponentProps<typeof SpaceDetail>>) {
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
        onRetry={() => undefined}
        onOpenTerminal={() => undefined}
        {...props}
      />,
    ),
  );
  return renderer;
}

const byTestID = (renderer: ReturnType<typeof show>, testID: string) =>
  renderer.container.queryAll((node) => node.props.testID === testID);

describe("SpaceDetail (IOSSpaceDetail)", () => {
  it("lists every pane of every tab, and says what an agent waits for", () => {
    const renderer = show({ inboxes });
    const rows = renderer.container.queryAll((node) => node.type === "Pressable");
    expect(rows.map((node) => node.props.accessibilityLabel)).toEqual([
      "claude, Needs you, Ready to tick acceptance?",
      "zsh, ~/sigo",
      "codex, ~/sigo",
    ]);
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

  it("says that a terminal could not be started, and keeps the list", () => {
    const renderer = show({ createError: "Could not make a terminal right now." });
    expect(byTestID(renderer, "space-add-terminal-error")).toHaveLength(1);
    expect(byTestID(renderer, "space-pane-t1")).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it("offers a terminal where nothing runs, unless the computer is out of reach", () => {
    const empty = { version: 3, value: { spaces: [{ id: "sp-main", name: "sigo-13", tabs: [] }] } };
    const onAddTerminal = vi.fn();
    const renderer = show({ layout: empty, onAddTerminal });
    const state = () => renderer.container.queryAll((node) => node.type === "EmptyState")[0];
    act(() => state()?.props.action.onPress());
    expect(onAddTerminal).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());

    const offline = show({ layout: empty, offlineSnapshot: true });
    expect(
      offline.container.queryAll((node) => node.type === "EmptyState")[0]?.props.action,
    ).toBeUndefined();
    act(() => offline.unmount());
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
      (element) => element.props?.accessibilityLabel === "Back to Spaces",
    )[0];
    expect(back).toBeDefined();
    const style = Array.isArray(back?.props.style)
      ? Object.assign({}, ...back.props.style)
      : back?.props.style;
    expect(style).toMatchObject({ minHeight: 44 });
    act(() => renderer.unmount());
  });
});
