import { act, useEffect, type ComponentType, type ReactElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useConfirmDestructive } from "./infra/confirm-destructive/useConfirmDestructive.ts";
import {
  createSheetPresence,
  SheetPresenceContext,
  useIsSheetOccludingScreen,
  useIsSheetOpen,
} from "./infra/sheet-presence/sheetPresence.ts";

const mocks = vi.hoisted(() => ({
  platform: { OS: "android" },
  alert: vi.fn(),
  actionSheet: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: mocks.platform,
  Alert: { alert: mocks.alert },
  ActionSheetIOS: { showActionSheetWithOptions: mocks.actionSheet },
}));

const Probe = "Probe" as unknown as ComponentType<Record<string, unknown>>;

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(container: TestInstance, testID: string): TestInstance | undefined {
  return container.queryAll((element) => element.props.testID === testID)[0];
}

let confirmDestructive: ReturnType<typeof useConfirmDestructive> | null = null;

function ConfirmProbe() {
  const confirm = useConfirmDestructive();
  useEffect(() => {
    confirmDestructive = confirm;
  });
  return <Probe testID="confirm-probe" />;
}

function PresenceProbe() {
  return (
    <Probe testID="presence" open={useIsSheetOpen()} occluding={useIsSheetOccludingScreen()} />
  );
}

beforeEach(() => {
  mocks.alert.mockReset();
  mocks.actionSheet.mockReset();
  mocks.platform.OS = "android";
});

describe("sheetPresence", () => {
  it("reports coverage separately and emits idle only when the last sheet closes", async () => {
    const idle = vi.fn();
    const scope = createSheetPresence();
    const unsubscribe = scope.subscribeIdle(idle);
    const renderer = render(
      <SheetPresenceContext value={scope}>
        <PresenceProbe />
      </SheetPresenceContext>,
    );
    const presence = () => byTestID(renderer.container, "presence")?.props;

    act(() =>
      scope.report("sheet-a", {
        active: true,
        covering: false,
        parentId: null,
        release: () => undefined,
      }),
    );
    expect(presence()).toMatchObject({ open: true, occluding: false });

    act(() =>
      scope.report("sheet-a", {
        active: true,
        covering: true,
        parentId: null,
        release: () => undefined,
      }),
    );
    expect(presence()).toMatchObject({ open: true, occluding: true });

    act(() =>
      scope.report("sheet-b", {
        active: true,
        covering: false,
        parentId: null,
        release: () => undefined,
      }),
    );
    act(() => scope.report("sheet-a", undefined));
    expect(idle).not.toHaveBeenCalled();
    expect(presence()?.open).toBe(true);

    act(() => scope.report("sheet-b", undefined));
    expect(presence()).toMatchObject({ open: false, occluding: false });
    expect(idle).toHaveBeenCalledTimes(1);
    unsubscribe();
    await act(async () => renderer.unmount());
  });
});

describe("useConfirmDestructive", () => {
  it("Android：系统 Alert 两个动作，只在确认时回调", async () => {
    const renderer = render(<ConfirmProbe />);
    const onConfirm = vi.fn();
    const onAlternative = vi.fn();

    act(() =>
      confirmDestructive!({
        title: "删除设备？",
        message: "撤销后需要重新配对。",
        confirmLabel: "删除设备",
        onConfirm,
        alternative: { label: "删除并断开", onPress: onAlternative },
      }),
    );

    expect(mocks.alert).toHaveBeenCalledTimes(1);
    const [title, message, buttons] = mocks.alert.mock.calls[0] as [
      string,
      string,
      { text: string; style: string; onPress?: () => void }[],
    ];
    expect(title).toBe("删除设备？");
    expect(message).toBe("撤销后需要重新配对。");
    expect(buttons.map((button) => button.text)).toEqual(["Cancel", "删除设备", "删除并断开"]);

    act(() => buttons[1]?.onPress?.());
    act(() => buttons[2]?.onPress?.());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onAlternative).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
  });

  it("iOS：系统 action sheet 用 destructive / cancel 下标结算", async () => {
    mocks.platform.OS = "ios";
    const renderer = render(<ConfirmProbe />);
    const onConfirm = vi.fn();

    act(() =>
      confirmDestructive!({
        message: "此操作不可撤销。",
        confirmLabel: "删除",
        onConfirm,
      }),
    );

    const [options, callback] = mocks.actionSheet.mock.calls[0] as [
      {
        message: string;
        options: string[];
        destructiveButtonIndex: number;
        cancelButtonIndex: number;
        userInterfaceStyle: string;
      },
      (index: number) => void,
    ];
    expect(options).toMatchObject({
      message: "此操作不可撤销。",
      options: ["删除", "Cancel"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
      userInterfaceStyle: "dark",
    });

    act(() => callback(1));
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => callback(0));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
  });
});
