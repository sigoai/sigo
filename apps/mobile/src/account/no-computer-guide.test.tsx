import { act, type ReactElement } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { platformState, shareMock, setStringAsyncMock } = vi.hoisted(() => {
  const platformState: { OS: "ios" | "android" } = { OS: "ios" };
  return {
    platformState,
    shareMock: vi.fn(),
    setStringAsyncMock: vi.fn(),
  };
});

vi.mock("react-native", () => ({
  Platform: platformState,
  Pressable: "Pressable",
  Share: {
    share: shareMock,
    sharedAction: "sharedAction",
    dismissedAction: "dismissedAction",
  },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: "Text",
  View: "View",
}));

vi.mock("expo-clipboard", () => ({
  setStringAsync: setStringAsyncMock,
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#4F57D9",
    fg: "#000000",
    fgOnAccent: "#FFFFFF",
    fgSubtle: "#666666",
    fillRegular: "#E5E5EA",
  }),
}));

vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  const { useCopy } = await import("../ui/infra/use-copy/useCopy.ts");
  return {
    Button: "Button",
    Icon: "Icon",
    IconHero: "IconHero",
    SettingsGroup: "SettingsGroup",
    SettingsRow: (props: Record<string, unknown>) =>
      createElement(
        "SettingsRow",
        props,
        props.leading as never,
        props.sub as never,
        props.control as never,
      ),
    Spinner: "Spinner",
    useCopy,
  };
});

import { NoComputerGuide } from "./no-computer-guide.tsx";

const EXPECTED_DOWNLOAD_URL = "https://github.com/sigoai/sigo/releases/latest";

function render(node: ReactElement) {
  const renderer = createRoot({
    textComponentTypes: ["Text", "Button", "IconHero", "SettingsRow"],
  });
  act(() => renderer.render(node));
  return renderer;
}

function byTestId(renderer: ReturnType<typeof render>, testID: string) {
  const match = renderer.container.queryAll((element) => element.props.testID === testID)[0];
  if (!match) throw new Error(`Missing testID=${testID}`);
  return match;
}

function invokePress(element: { props: Record<string, unknown> }) {
  const onPress = element.props.onPress;
  if (typeof onPress !== "function") throw new Error("Element has no onPress handler");
  return (onPress as () => unknown)();
}

describe("NoComputerGuide", () => {
  beforeEach(() => {
    platformState.OS = "ios";
    shareMock.mockReset();
    setStringAsyncMock.mockReset();
    shareMock.mockResolvedValue({ action: "sharedAction" });
    setStringAsyncMock.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the three-row onboarding card, iOS device code footnote, and waiting indicator", () => {
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={vi.fn()} />);

    const hero = renderer.container.queryAll((element) => element.type === "IconHero")[0];
    expect(hero?.props.title).toBe("No computer yet");
    expect([hero?.props.children].flat().join("")).toContain("sign in as alex-chen.");

    const group = renderer.container.queryAll((element) => element.type === "SettingsGroup")[0];
    expect(group?.props.footer).toBe("CLI sign-in shows a device code. Confirm it on this iPhone.");

    const rows = renderer.container.queryAll((element) => element.type === "SettingsRow");
    expect(rows.map((row) => row.props.label)).toEqual([
      "Send the download link to your computer",
      "Server has no GUI",
      "Enter device code from computer",
    ]);
    expect(rows[0]?.props.sub).toBe("macOS · Windows · Linux desktop");

    const texts = renderer.container
      .queryAll((element) => element.type === "Text")
      .map((element) => [element.props.children].flat().join(""));
    expect(texts).toContain("sigo computer link --device-code");
    expect(texts).toContain("Waiting for computer to come online…");

    act(() => renderer.unmount());
  });

  it("shares the desktop download URL with distinct url and message on iOS", async () => {
    platformState.OS = "ios";
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={vi.fn()} />);

    await act(async () => {
      await invokePress(byTestId(renderer, "share-download-link"));
    });

    expect(shareMock).toHaveBeenCalledTimes(1);
    const payload = shareMock.mock.calls[0]?.[0] as { url?: string; message?: string };
    expect(payload.url).toBe(EXPECTED_DOWNLOAD_URL);
    expect(payload.message).toBeTruthy();
    expect(payload.message).not.toContain(EXPECTED_DOWNLOAD_URL);
    expect(setStringAsyncMock).not.toHaveBeenCalled();

    act(() => renderer.unmount());
  });

  it("uses phone footnote and embeds the desktop download URL in message on Android", async () => {
    platformState.OS = "android";
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={vi.fn()} />);

    const group = renderer.container.queryAll((element) => element.type === "SettingsGroup")[0];
    expect(group?.props.footer).toBe("CLI sign-in shows a device code. Confirm it on this phone.");

    await act(async () => {
      await invokePress(byTestId(renderer, "share-download-link"));
    });

    expect(shareMock).toHaveBeenCalledTimes(1);
    const payload = shareMock.mock.calls[0]?.[0] as { url?: string; message?: string };
    expect(payload.url).toBeUndefined();
    expect(payload.message).toContain(EXPECTED_DOWNLOAD_URL);
    expect(setStringAsyncMock).not.toHaveBeenCalled();

    act(() => renderer.unmount());
  });

  it("falls back to copying the download URL with temporary Copied link feedback when Share fails", async () => {
    vi.useFakeTimers();
    shareMock.mockRejectedValueOnce(new Error("Share sheet unavailable"));
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={vi.fn()} />);

    await act(async () => {
      await invokePress(byTestId(renderer, "share-download-link"));
    });

    expect(setStringAsyncMock).toHaveBeenCalledWith(EXPECTED_DOWNLOAD_URL);
    expect(byTestId(renderer, "share-download-link").props.value).toBe("Copied link");

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(byTestId(renderer, "share-download-link").props.value).toBeUndefined();

    act(() => renderer.unmount());
  });

  it("does not copy to clipboard when the user dismisses the OS share sheet", async () => {
    shareMock.mockResolvedValueOnce({ action: "dismissedAction" });
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={vi.fn()} />);

    await act(async () => {
      await invokePress(byTestId(renderer, "share-download-link"));
    });

    expect(setStringAsyncMock).not.toHaveBeenCalled();
    expect(byTestId(renderer, "share-download-link").props.value).toBeUndefined();

    act(() => renderer.unmount());
  });

  it("copies sigo computer link --device-code when pressing the copy command button", async () => {
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={vi.fn()} />);

    const copyButton = byTestId(renderer, "copy-sigo-login");
    expect(copyButton.props.children).toBe("Copy");

    await act(async () => {
      await invokePress(copyButton);
    });

    expect(setStringAsyncMock).toHaveBeenCalledWith("sigo computer link --device-code");
    expect(byTestId(renderer, "copy-sigo-login").props.children).toBe("Copied");

    act(() => renderer.unmount());
  });

  it("says when neither the command nor the download link could be copied", async () => {
    setStringAsyncMock.mockRejectedValue(new Error("Clipboard denied"));
    shareMock.mockRejectedValueOnce(new Error("No share sheet"));
    const root = render(<NoComputerGuide name="Mei" onConfirmDevice={vi.fn()} />);

    await act(async () => byTestId(root, "copy-sigo-login").props.onPress());
    expect(byTestId(root, "copy-sigo-login").props.children).toBe("Copy failed");
    await act(async () => byTestId(root, "share-download-link").props.onPress());
    expect(byTestId(root, "share-download-link").props.value).toBe("Copy failed");
    act(() => root.unmount());
  });

  it("invokes onConfirmDevice when pressing the device code row", () => {
    const onConfirmDevice = vi.fn();
    const renderer = render(<NoComputerGuide name="alex-chen" onConfirmDevice={onConfirmDevice} />);

    act(() => {
      invokePress(byTestId(renderer, "confirm-device-code"));
    });

    expect(onConfirmDevice).toHaveBeenCalledTimes(1);

    act(() => renderer.unmount());
  });
});
