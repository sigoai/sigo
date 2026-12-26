import type { BotSummary, BotTask, GetProofDiffResponse } from "@sigo/bots/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Image: "Image",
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
import { ProofDiffModal, ProofMediaModal } from "./live-preview-sheet.tsx";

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
  autonomyLevel: "routine_questions",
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
          proofs={[]}
          onOpenProof={vi.fn()}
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

  it("makes a task row pressable only when the chat has a card to go to", () => {
    const task = (id: string, number: number) =>
      ({ id, number, title: id, status: "in_progress" }) as unknown as BotTask;
    const onSelectTask = vi.fn();
    const root = newRoot();
    act(() =>
      root.render(
        <BotHomeTasksTab
          tasks={[task("with-card", 1), task("no-card", 2)]}
          openableTaskIds={new Set(["with-card"])}
          onSelectTask={onSelectTask}
        />,
      ),
    );
    expect(byTestId(root, "bot-home-task-1").props).toMatchObject({
      accessibilityRole: "button",
      disabled: false,
    });
    expect(byTestId(root, "bot-home-task-2").props.disabled).toBe(true);
    expect(byTestId(root, "bot-home-task-2").props.accessibilityRole).toBeUndefined();
    act(() => root.unmount());
  });
});

describe("Bot activity row", () => {
  it("offers no expansion for finished work without steps, and says so while work goes on", () => {
    const root = newRoot();
    const render = (live: boolean) =>
      act(() =>
        root.render(
          <ActivitySummaryBlock
            id="a"
            label="Worked for 1m"
            entries={[]}
            live={live}
            onCorrectDelegated={vi.fn()}
          />,
        ),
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

  it("keeps the correction with the reason when it could not be sent", async () => {
    const root = newRoot();
    act(() =>
      root.render(
        <ActivitySummaryBlock
          id="t1"
          label="Worked for 1m"
          entries={[
            {
              id: "e1",
              kind: "delegated_answer",
              delegatedAnswerId: "d1",
              question: "Which branch?",
              answer: "main",
              createdAt: 1,
            } as never,
          ]}
          onCorrectDelegated={offline}
        />,
      ),
    );
    act(() => byTestId(root, "bot-activity-toggle-t1").props.onPress());
    act(() => byTestId(root, "bot-delegated-correct-d1").props.onPress());
    act(() => byTestId(root, "bot-delegated-input-d1").props.onChangeText("release"));
    await act(async () => byTestId(root, "bot-delegated-submit-d1").props.onPress());
    expect(byTestId(root, "bot-delegated-input-d1").props.value).toBe("release");
    expect(byTestId(root, "bot-delegated-error-d1").props.children).toBe(
      "Could not send the correction. Check the connection to this Bot and try again.",
    );
    act(() => root.unmount());
  });
});

describe("delivery proof modals", () => {
  it("says when there is no change to show for the opened file", () => {
    const root = newRoot();
    act(() =>
      root.render(
        <ProofDiffModal
          visible
          loading={false}
          data={{ taskNumber: 7, files: [] } as unknown as GetProofDiffResponse}
          initialFilePath="src/gone.ts"
          onClose={vi.fn()}
        />,
      ),
    );
    expect(byTestId(root, "proof-diff-empty").props.children).toBe(
      "No change to show for src/gone.ts.",
    );
    act(() => root.unmount());
  });

  it("shows an inline screenshot and says where a recording can be watched", () => {
    const root = newRoot();
    act(() =>
      root.render(
        <ProofMediaModal
          visible
          title="Delivery"
          media={[
            {
              id: "shot",
              kind: "screenshot",
              label: "Home",
              mimeType: "image/png",
              dataUrl: "data:image/png;base64,AAAA",
              width: 200,
              height: 100,
            },
            { id: "clip", kind: "recording", label: "Flow", mimeType: "video/mp4" },
          ]}
          onClose={vi.fn()}
        />,
      ),
    );
    const images = root.container.queryAll((node) => node.type === "Image");
    expect(images.map((image) => image.props)).toEqual([
      expect.objectContaining({
        source: { uri: "data:image/png;base64,AAAA" },
        accessibilityLabel: "Home",
      }),
    ]);
    expect(byTestId(root, "proof-media-note-clip").props.children).toBe(
      "Open this delivery in Sigo on your computer to watch the recording.",
    );
    act(() => root.unmount());
  });
});
