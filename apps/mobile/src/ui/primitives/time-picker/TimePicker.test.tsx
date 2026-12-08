// TimePicker: native compact UIDatePicker (time) on iOS, falling back to a time pill + system dialog on Android.
import { act, createElement } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TimePicker } from "./TimePicker.tsx";

const { platform, openAndroidMock } = vi.hoisted(() => ({
  platform: { OS: "ios" },
  openAndroidMock: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: platform,
  Pressable: "Pressable",
  Text: "Text",
}));
vi.mock("@react-native-community/datetimepicker", () => ({
  default: (props: Record<string, unknown>) => createElement("RNDateTimePicker", props),
  DateTimePickerAndroid: { open: openAndroidMock },
}));
vi.mock("../../../platform/theme/themeState.ts", () => ({ useResolvedTheme: () => "dark" }));
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fillPrimary: "#f2f2f2" }),
}));

// Local timezone 09:30 -- assertions only check hours and minutes, independent of machine timezone.
const NINE_THIRTY = new Date(2026, 9, 26, 9, 30);
const TEN_FIFTEEN = new Date(2026, 9, 26, 10, 15);

function render(onChange: (date: Date) => void = vi.fn()) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    renderer.render(
      <TimePicker
        value={NINE_THIRTY}
        onChange={onChange}
        accessibilityLabel="运行时间"
        testID="run-time"
        minuteInterval={15}
      />,
    ),
  );
  return renderer.container;
}

function one(container: TestInstance, predicate: (node: TestInstance) => boolean): TestInstance {
  const matches = container.queryAll(predicate);
  expect(matches).toHaveLength(1);
  const match = matches[0];
  if (match === undefined) throw new Error("missing");
  return match;
}

beforeEach(() => openAndroidMock.mockClear());

describe("TimePicker · iOS", () => {
  beforeEach(() => {
    platform.OS = "ios";
  });

  it("渲染 compact 时间选择器，跟 App 主题档与强调色", () => {
    const picker = one(render(), (n) => n.type === "RNDateTimePicker");
    expect(picker.props).toMatchObject({
      value: NINE_THIRTY,
      mode: "time",
      display: "compact",
      themeVariant: "dark",
      accentColor: "#f2f2f2",
      minuteInterval: 15,
      accessibilityLabel: "运行时间",
      testID: "run-time",
    });
  });

  it("选定新时间即回调", () => {
    const onChange = vi.fn();
    const picker = one(render(onChange), (n) => n.type === "RNDateTimePicker");
    act(() => (picker.props.onValueChange as (e: unknown, d: Date) => void)({}, TEN_FIFTEEN));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(TEN_FIFTEEN);
  });
});

describe("TimePicker · Android 退化", () => {
  beforeEach(() => {
    platform.OS = "android";
  });

  it("不挂内联选择器，胶囊显示当前时分", () => {
    const container = render();
    expect(container.queryAll((n) => n.type === "RNDateTimePicker")).toHaveLength(0);
    const pill = one(container, (n) => n.props.testID === "run-time");
    expect(pill.props.accessibilityRole).toBe("button");
    expect(pill.props.accessibilityLabel).toBe("运行时间");
    expect(one(pill, (n) => n.type === "Text").children.join("")).toContain("9:30");
  });

  it("点胶囊开系统时间对话框，选定即回调", () => {
    const onChange = vi.fn();
    const container = render(onChange);
    act(() => (one(container, (n) => n.props.testID === "run-time").props.onPress as () => void)());

    expect(openAndroidMock).toHaveBeenCalledOnce();
    const args = openAndroidMock.mock.calls[0]?.[0] as {
      value: Date;
      mode: string;
      minuteInterval: number;
      is24Hour: boolean;
      onValueChange: (e: unknown, d: Date) => void;
    };
    expect(args).toMatchObject({
      value: NINE_THIRTY,
      mode: "time",
      minuteInterval: 15,
    });
    expect(typeof args.is24Hour).toBe("boolean");
    args.onValueChange({}, TEN_FIFTEEN);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(TEN_FIFTEEN);
  });
});
