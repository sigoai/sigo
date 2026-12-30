import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { AgentMenu } from "./compose-menu.tsx";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 844, width: 390 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({ fg: "#fff" }) }));
vi.mock("../ui/index.ts", () => ({
  AgentMark: "AgentMark",
  Icon: "Icon",
  SettingsGroup: "SettingsGroup",
  SettingsRow: "SettingsRow",
  SheetScrollView: "SheetScrollView",
  Skeleton: "Skeleton",
  SpaceMark: "SpaceMark",
}));

describe("AgentMenu (IOSCompose)", () => {
  it("renders six agent tiles and Model/Effort rows with Default first", () => {
    const onChoose = vi.fn();
    const onModel = vi.fn();
    const onEffort = vi.fn();
    const onDone = vi.fn();
    const root = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      root.render(
        <AgentMenu
          chosen="claude"
          settings={{
            loading: false,
            options: {
              supported: true,
              models: [
                { value: "opus", name: "Opus" },
                { value: "sonnet", name: "Sonnet" },
              ],
              efforts: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" },
              ],
            },
            model: undefined,
            effort: "high",
            onModel,
            onEffort,
          }}
          onChoose={onChoose}
          onDone={onDone}
        />,
      ),
    );

    const claudeTile = root.container.queryAll(
      (el) => el.props.testID === "compose-agent-claude",
    )[0]!;
    expect(claudeTile.props.accessibilityState).toEqual({ checked: true });

    const codexTile = root.container.queryAll(
      (el) => el.props.testID === "compose-agent-codex",
    )[0]!;
    act(() => codexTile.props.onPress());
    expect(onChoose).toHaveBeenCalledExactlyOnceWith("codex");

    const modelRow = root.container.queryAll((el) => el.props.testID === "compose-model")[0]!;
    expect(modelRow.props.menu.value).toBe("default");
    expect(modelRow.props.menu.options).toEqual([
      { value: "default", label: "Default" },
      { value: "opus", label: "Opus" },
      { value: "sonnet", label: "Sonnet" },
    ]);
    act(() => modelRow.props.menu.onSelect("opus"));
    expect(onModel).toHaveBeenCalledExactlyOnceWith("opus");
    act(() => modelRow.props.menu.onSelect("default"));
    expect(onModel).toHaveBeenLastCalledWith(undefined);

    const effortRow = root.container.queryAll((el) => el.props.testID === "compose-effort")[0]!;
    expect(effortRow.props.menu.value).toBe("high");
    act(() => effortRow.props.menu.onSelect("default"));
    expect(onEffort).toHaveBeenCalledExactlyOnceWith(undefined);

    const done = root.container.queryAll((el) => el.props.testID === "compose-agents-done")[0]!;
    act(() => done.props.onPress());
    expect(onDone).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it("shows loading skeleton rows while waiting for the computer's models", () => {
    const root = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      root.render(
        <AgentMenu
          chosen="claude"
          settings={{
            loading: true,
            options: { supported: true, models: [], efforts: [] },
            model: undefined,
            effort: undefined,
            onModel: vi.fn(),
            onEffort: vi.fn(),
          }}
          onChoose={vi.fn()}
          onDone={vi.fn()}
        />,
      ),
    );

    expect(
      root.container.queryAll((el) => el.props.testID === "compose-model-loading"),
    ).toHaveLength(1);
    expect(
      root.container.queryAll((el) => el.props.testID === "compose-effort-loading"),
    ).toHaveLength(1);
    act(() => root.unmount());
  });
});
