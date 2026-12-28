import type { BotSummary, LocalTaskHome, LocalTaskResultRow } from "@sigo/bots/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 0.5 },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
vi.mock("@expo/dom-webview", () => ({ DomWebView: "DomWebView" }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ accent: "#88f", fgMuted: "#aaa", fgSubtle: "#777", lineHair: "#333" }),
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  Icon: "Icon",
  LoadingPanel: "LoadingPanel",
  SkeletonBlocks: "SkeletonBlocks",
  WorkingText: "WorkingText",
  StatusDot: "StatusDot",
  Sheet: "Sheet",
  SheetHeader: "SheetHeader",
  Toggle: "Toggle",
  useSheet: () => ({ present: vi.fn(), cancel: vi.fn() }),
}));

import { ActivitySummaryBlock } from "./bot-chat-activity.tsx";
import { BotHomeSettings } from "./bot-home-settings.tsx";
import { BotHomeMaterialsTab, BotHomeTasksTab } from "./bot-home-tab-content.tsx";

type Root = ReturnType<typeof createRoot>;

function newRoot() {
  return createRoot({ textComponentTypes: ["Text", "Button", "Callout", "WorkingText"] });
}

function find(root: Root, id: string) {
  return root.container.queryAll((node) => node.props.testID === id);
}

function byTestId(root: Root, id: string) {
  const node = find(root, id)[0];
  if (!node) throw new Error(`Missing testID=${id}`);
  return node;
}

const offline = () => Promise.reject(new Error("This Bot conversation is offline."));

const bot = {
  id: "iris",
  name: "Iris",
  status: "active",
  autonomyLevel: "answer_for_me",
  guardrails: [{ id: "merge", label: "Merge to main", enabled: true }],
} as unknown as BotSummary;

describe("Bot home says when a change did not land", () => {
  it("shows the failure of autonomy, guardrail, pause and delete, and clears it on the next try", async () => {
    const onTogglePause = vi.fn(offline);
    const root = newRoot();
    act(() =>
      root.render(
        <BotHomeSettings
          bot={bot}
          modelSettings={null}
          connectors={null}
          freshStart={{
            pending: false,
            problem: null,
            waiting: false,
            reset: vi.fn(),
            start: vi.fn(),
          }}
          onFreshStarted={vi.fn()}
          onUpdateAutonomy={offline}
          onToggleGuardrail={offline}
          onTogglePause={onTogglePause}
          onDeleteBot={offline}
        />,
      ),
    );

    act(() => byTestId(root, "bot-home-answers-row").props.onPress());
    const askMe = () =>
      root.container.queryAll((node) =>
        String(node.props.accessibilityLabel).startsWith("Ask me everything."),
      )[0];
    await act(async () => askMe()?.props.onPress());
    expect(byTestId(root, "bot-home-settings-error").props.children).toBe(
      "Could not change whom an agent asks. Check the connection to this Bot and try again.",
    );
    expect(askMe()?.props.accessibilityState.checked).toBe(false);
    act(() => byTestId(root, "bot-home-answers-back").props.onPress());
    const toggle = root.container.queryAll((node) => node.type === "Toggle")[0];
    await act(async () => toggle?.props.onChange(false));
    expect(byTestId(root, "bot-home-settings-error").props.children).toContain("this guardrail");
    await act(async () => byTestId(root, "bot-home-pause-toggle").props.onPress());
    expect(byTestId(root, "bot-home-settings-error").props.children).toContain("pause Iris");
    act(() => byTestId(root, "bot-home-delete-button").props.onPress());
    expect(byTestId(root, "bot-home-delete-description").props.children).toContain(
      "Its Tasks are assigned to you. Work in progress continues.",
    );
    await act(async () => byTestId(root, "bot-home-delete-confirm").props.onPress());
    expect(byTestId(root, "bot-home-settings-error").props.children).toContain("delete Iris");

    onTogglePause.mockResolvedValueOnce(undefined as never);
    await act(async () => byTestId(root, "bot-home-pause-toggle").props.onPress());
    expect(find(root, "bot-home-settings-error")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("keeps the edited Bot file open with the reason when it could not be saved", async () => {
    const root = newRoot();
    act(() =>
      root.render(
        <BotHomeMaterialsTab
          documents={[{ kind: "soul", content: "Be brief", updatedAt: 1 } as never]}
          results={[]}
          now={0}
          onOpenChanges={vi.fn()}
          onSaveDocument={offline}
        />,
      ),
    );
    act(() => byTestId(root, "bot-doc-row-soul").props.onPress());
    act(() => byTestId(root, "bot-doc-editor-soul").props.onChangeText("Be very brief"));
    await act(async () => byTestId(root, "bot-doc-save").props.onPress());
    expect(byTestId(root, "bot-doc-editor-soul").props.value).toBe("Be very brief");
    expect(byTestId(root, "bot-doc-error").props.children).toBe(
      "Could not save SOUL.md. Check the connection to this Bot and try again.",
    );
    act(() => root.unmount());
  });

  it("opens the cards of a Task that needs you, and the words of one at work", () => {
    const home: LocalTaskHome = {
      needsYou: [{ id: "with-card", title: "Fix login", note: "to review" }],
      working: [{ id: "no-card", title: "Bump Rust" }],
      nobodyWorking: [],
      done: [],
      results: [],
    };
    const onOpen = vi.fn();
    const onDetails = vi.fn();
    const root = newRoot();
    act(() =>
      root.render(
        <BotHomeTasksTab
          home={home}
          openTask={(id) => (id === "with-card" ? onOpen : undefined)}
          openDetails={onDetails}
        />,
      ),
    );
    expect(byTestId(root, "bot-home-task-with-card").props).toMatchObject({
      accessibilityRole: "button",
      disabled: false,
    });
    act(() => byTestId(root, "bot-home-task-with-card").props.onPress());
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onDetails).not.toHaveBeenCalled();
    act(() => byTestId(root, "bot-home-details-with-card").props.onPress());
    act(() => byTestId(root, "bot-home-task-no-card").props.onPress());
    expect(onDetails.mock.calls).toEqual([["with-card"], ["no-card"]]);
    act(() => root.unmount());
  });

  it("does not say that there are no Tasks while they cannot be read", () => {
    const root = newRoot();
    const onRetry = vi.fn();
    act(() =>
      root.render(
        <BotHomeTasksTab
          home={{ needsYou: [], working: [], nobodyWorking: [], done: [], results: [] }}
          unread={{ text: "Could not read the Tasks.", onRetry }}
          openTask={() => undefined}
          openDetails={() => undefined}
        />,
      ),
    );
    const shown = root.container.queryAll((node) => node.type === "Text");
    expect(shown.map((node) => node.props.children)).toEqual(["Could not read the Tasks."]);
    act(() => root.container.queryAll((node) => node.type === "Button")[0]?.props.onPress());
    expect(onRetry).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it("opens the files and the preview of a result, by the Attempt that delivered it", () => {
    const captured = {
      kind: "captured",
      files: [],
      totalFiles: 0,
      addedLines: 3,
      removedLines: 1,
      leftOut: [],
    } as const;
    const result: LocalTaskResultRow = {
      taskId: "t1",
      attemptId: "a1",
      revision: 2,
      title: "Fix login",
      presentedAt: 0,
      captured,
      preview: { title: "Login page", asleep: true },
    };
    const onOpenChanges = vi.fn();
    const onOpenPreview = vi.fn();
    const root = newRoot();
    const render = (reachable: boolean) =>
      act(() =>
        root.render(
          <BotHomeMaterialsTab
            documents={[]}
            results={[result]}
            now={60_000}
            onOpenChanges={onOpenChanges}
            {...(reachable && { onOpenPreview })}
            onSaveDocument={offline}
          />,
        ),
      );
    render(true);
    act(() => byTestId(root, "bot-home-result-t1").props.onPress());
    expect(onOpenChanges).toHaveBeenCalledWith({
      taskId: "t1",
      attemptId: "a1",
      revision: 2,
      captured,
    });
    const preview = byTestId(root, "bot-home-preview-t1");
    expect(preview.props.accessibilityLabel).toBe("Wake and open Login page");
    act(() => preview.props.onPress());
    expect(onOpenPreview).toHaveBeenCalledWith({ attemptId: "a1", preview: result.preview });
    render(false);
    expect(find(root, "bot-home-preview-t1")).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("Bot activity row", () => {
  it("offers no expansion for finished work without steps, and says so while work goes on", () => {
    const root = newRoot();
    const render = (live: boolean) =>
      act(() =>
        root.render(<ActivitySummaryBlock id="a" label="Worked for 1m" entries={[]} live={live} />),
      );
    render(false);
    expect(byTestId(root, "bot-activity-toggle-a").props.disabled).toBe(true);
    expect(
      root.container.queryAll((node) => String(node.props.name).startsWith("chevron")),
    ).toHaveLength(0);

    render(true);
    act(() => byTestId(root, "bot-activity-toggle-a").props.onPress());
    expect(byTestId(root, "bot-activity-empty-a").props.children).toBe("No steps to show yet.");
    act(() => root.unmount());
  });
});
