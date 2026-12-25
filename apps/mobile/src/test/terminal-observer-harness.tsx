import type { EnvironmentProjectionState, LocalCoreStatus } from "@sigo/environment/contract";
import { act, useState } from "react";
import { createRoot as createTestRoot, type Root, type TestInstance } from "test-renderer";
import { afterEach, expect, vi } from "vitest";

import type { EnvironmentConnection } from "../environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "../environment/environment-projection.ts";
import type { AccessRefusal } from "../environment/join.ts";
import type { PageHeader } from "../page-header/page-header.ts";
import type { TerminalChannel, ChannelEvent } from "../terminal-channel.ts";
import { terminalDraftTargetFromLink } from "../terminal-drafts.ts";
import { terminalMessageBoxes } from "../terminal-message-box-state.ts";
import { TerminalObserver } from "../terminal-observer.tsx";
import type { TerminalModes } from "../ui/patterns/terminal-key-bar/terminalModes.ts";
import { fakeEnvironmentConnection } from "./environment-connection.ts";

export type ObserveEvent = ChannelEvent;

/**
 * Roots a test left mounted keep observing (and auto-reconnecting) after it ends, and can take the next test's
 * stream events; unmount every root after each test.
 */
const mountedRoots = new Set<Root>();
export function createRoot(...args: Parameters<typeof createTestRoot>): Root {
  const root = createTestRoot(...args);
  mountedRoots.add(root);
  return root;
}
afterEach(() => {
  for (const root of mountedRoots) {
    try {
      act(() => root.unmount());
    } catch {
      // Already unmounted by the test.
    }
  }
  mountedRoots.clear();
});

export function controlEvent(
  owner: "none" | "self" | "other" = "self",
  epoch = 1,
): Extract<ObserveEvent, { kind: "control" }> {
  return {
    kind: "control",
    owner,
    epoch,
    viewers: [],
    ...(owner === "other" && { holder: { kind: "computer" as const } }),
  };
}
export const resizeEvent: ObserveEvent = { kind: "resize", cols: 20, rows: 8 };
export const dataEvent: ObserveEvent = { kind: "data", data: new TextEncoder().encode("hello") };

/** Mock for the terminal screen data channel: events come from `events`; take, input, resize, and image are recorded on vi.fn. */
export const channel = {
  take: vi.fn<TerminalChannel["take"]>(),
  input: vi.fn<TerminalChannel["input"]>(async () => undefined),
  resize: vi.fn<TerminalChannel["resize"]>(async () => undefined),
  setVisible: vi.fn<TerminalChannel["setVisible"]>(),
  pasteImage: vi.fn<TerminalChannel["pasteImage"]>(),
  close: vi.fn<TerminalChannel["close"]>(),
};

/** Provide these events for the next (or every) terminal open. */
export function openWith(events: () => AsyncGenerator<ObserveEvent, undefined>) {
  return async (): Promise<TerminalChannel> => ({ ...channel, events: events() });
}

export class TerminalStream {
  #queue: ObserveEvent[] = [];
  #ended = false;
  #wake: (() => void) | undefined;

  push(event: ObserveEvent) {
    this.#queue.push(event);
    this.#wake?.();
  }

  end() {
    this.#ended = true;
    this.#wake?.();
  }

  async *events(): AsyncGenerator<ObserveEvent, undefined> {
    for (;;) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = undefined;
    }
  }
}

export function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

export function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

export async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export interface HarnessProps {
  environment: EnvironmentConnection;
  environmentState?: MobileEnvironmentProjectionState;
  active?: boolean;
  coreId?: string;
  onAccessRequired: (reason?: AccessRefusal) => void;
  reconnectToken?: number;
  initialDraft?: string;
  initialUnconfirmed?: boolean;
  tablet?: boolean;
  visible?: boolean;
  /** Whether the pane starts with its message box open. */
  messageBoxOpen?: boolean;
  pageHeader?: PageHeader;
  headerHidden?: boolean;
  onComputers?: () => void;
  onTerminalModes?: (modes: TerminalModes) => void;
}

export function harnessLink(coreId = "core") {
  return {
    service: new URL("https://example.test"),
    environmentId: "env",
    reference: { environmentId: "env", coreId, terminalId: "t1" },
    href: `sigo://remote?environment=env&core=${coreId}&terminal=t1`,
  };
}

export function Harness({
  environment,
  environmentState,
  active = true,
  coreId = "core",
  onAccessRequired,
  reconnectToken = 0,
  initialDraft = "kept draft",
  initialUnconfirmed = false,
  tablet = false,
  visible = true,
  messageBoxOpen = true,
  pageHeader,
  headerHidden = false,
  onComputers,
  onTerminalModes,
}: HarnessProps) {
  // A new link object on every render, as the page passes one.
  const link = harnessLink(coreId);
  useState(() => terminalMessageBoxes.setOpen(terminalDraftTargetFromLink(link), messageBoxOpen));
  const [draft, setDraft] = useState(initialDraft);
  const [replyUnconfirmed, setReplyUnconfirmed] = useState(initialUnconfirmed);
  const [pasteNotice, setPasteNotice] = useState("");
  return (
    <TerminalObserver
      clipboardFeedback={{
        pasteNotice,
        setPasteNotice,
      }}
      link={link}
      environment={environment}
      environmentState={environmentState}
      active={active}
      draft={draft}
      setDraft={setDraft}
      replyUnconfirmed={replyUnconfirmed}
      setReplyUnconfirmed={setReplyUnconfirmed}
      onAccessRequired={onAccessRequired}
      onRetry={() => undefined}
      reconnectToken={reconnectToken}
      tablet={tablet}
      visible={visible}
      headerHidden={headerHidden}
      {...(pageHeader && { pageHeader })}
      {...(onComputers && { onComputers })}
      {...(onTerminalModes && { onTerminalModes })}
    />
  );
}

export function environment() {
  const join = vi.fn<EnvironmentConnection["join"]>().mockResolvedValue(undefined);
  return { ...fakeEnvironmentConnection(), join };
}

/** Renderers whose frame has a size. */
const laidOut = new WeakSet<Root>();

/** The native view reports its cells. A device has laid out the frame by then, so do that too. */
export async function openTerminal(renderer: Root) {
  if (!laidOut.has(renderer)) layoutTerminal(renderer);
  const native = byTestID(renderer, "native-terminal");
  act(() =>
    native.props.onResize({
      nativeEvent: { cols: 20, rows: 8, cellWidth: 8, cellHeight: 16, pixel: 1 },
    }),
  );
  await flush();
}

/** Give the terminal canvas a visible size to compute preferredGrid, before or after `openTerminal`. */
export function layoutTerminal(renderer: Root, width = 160, height = 128) {
  laidOut.add(renderer);
  const scroll = renderer.container.queryAll(
    (element) => element.type === "ScrollView" && typeof element.props.onLayout === "function",
  )[0];
  act(() =>
    scroll?.props.onLayout?.({
      nativeEvent: { layout: { x: 0, y: 0, width, height } },
    }),
  );
}

export function toolsMenu(renderer: Root): TestInstance {
  const matches = renderer.container.queryAll((element) => element.type === "ToolsMenu");
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

export const flowCapture = (lines: string[], grid = { cols: 20, rows: 8 }) =>
  JSON.stringify({
    layout: "flow",
    ...grid,
    rowsInHistory: lines.map((line) => ({
      wrapped: false,
      cells: Array.from(line, (text) => ({ text, columns: text === "界" ? 2 : 1, style: 0 })),
    })),
  });

export const LOCAL_CORE_OK: LocalCoreStatus = {
  state: "connected",
  generation: 1,
  freshness: "fresh",
  lastSyncedAt: 1_000,
};

export function makeEnvState(
  overrides: Partial<MobileEnvironmentProjectionState> = {},
  projectionOverrides: Partial<EnvironmentProjectionState> = {},
): MobileEnvironmentProjectionState {
  const localCore = projectionOverrides.localCore ?? LOCAL_CORE_OK;
  const projection: EnvironmentProjectionState = {
    revision: 1,
    generation: 1,
    localCore,
    machines: [],
    directory: {
      environmentId: "env",
      name: "MacBook Pro",
      freshness: localCore.freshness,
      coreStatus: localCore,
      cores: [{ coreId: "core", name: "默认 core", freshness: localCore.freshness, terminals: [] }],
    },
    ...projectionOverrides,
  };
  return {
    phase: "ready",
    projection,
    waiting: undefined,
    refusal: undefined,
    transport: "connected",
    coreUnavailable: false,
    updatedAt: 1_000,
    disconnectedAt: undefined,
    recoveries: 0,
    ...overrides,
  };
}
