import { act } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const camera = vi.hoisted(() => ({
  permission: { granted: false, canAskAgain: true },
  request: vi.fn(async () => undefined as unknown),
  options: vi.fn(),
}));
const openSettings = vi.hoisted(() => vi.fn(async () => undefined));
const alert = vi.hoisted(() => vi.fn());
vi.mock("expo-camera", () => ({
  CameraView: "CameraView",
  useCameraPermissions: (options: unknown) => {
    camera.options(options);
    return [camera.permission, camera.request];
  },
}));
vi.mock("react-native", () => ({
  Alert: { alert },
  Linking: { openSettings },
  Pressable: "Pressable",
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../ui/index.ts", () => ({ Button: "Button", Icon: "Icon", hitSlopFor: () => 0 }));
vi.mock("./pair-confirmation.tsx", () => ({ PairConfirmation: "PairConfirmation" }));

import type { AddDeviceCode } from "@sigo/access/contract";

import { themeVarStyles } from "../platform/theme/themeVarStyles.ts";
import { PairScreen } from "./pair-screen.tsx";

function render(initialCode?: AddDeviceCode) {
  const root = createRoot({ textComponentTypes: ["Text", "Button"] });
  act(() =>
    root.render(
      <PairScreen
        initialCode={initialCode}
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => undefined)}
        committed={() => undefined}
      />,
    ),
  );
  return root;
}

beforeEach(() => {
  camera.permission = { granted: false, canAskAgain: true };
  camera.request.mockClear();
  camera.options.mockClear();
  openSettings.mockClear();
  alert.mockClear();
});

it("asks for the camera while the system can still ask, and shows no flashlight without a camera", async () => {
  const root = render();
  const button = root.container.queryAll((node) => node.type === "Button")[0];
  expect(button?.props.children).toBe("Allow camera access");
  await act(async () => button?.props.onPress());
  expect(camera.request).toHaveBeenCalledTimes(1);
  expect(
    root.container.queryAll((node) => node.props.accessibilityLabel === "Turn on flashlight"),
  ).toHaveLength(0);
  act(() => root.unmount());
});

it("leads to system settings once the system no longer asks, and says when they cannot open", async () => {
  camera.permission = { granted: false, canAskAgain: false };
  const root = render();
  const button = root.container.queryAll((node) => node.type === "Button")[0];
  expect(button?.props.children).toBe("Open Settings");
  await act(async () => button?.props.onPress());
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(camera.request).not.toHaveBeenCalled();

  openSettings.mockRejectedValueOnce(new Error("No settings"));
  await act(async () => button?.props.onPress());
  expect(alert).toHaveBeenCalledWith(
    "Could not open Settings",
    "Open the system settings and allow the camera for Sigo.",
  );
  act(() => root.unmount());
});

it("offers the flashlight with a running camera", () => {
  camera.permission = { granted: true, canAskAgain: true };
  const root = render();
  const torch = root.container.queryAll(
    (node) => node.props.accessibilityLabel === "Turn on flashlight",
  )[0];
  act(() => torch?.props.onPress());
  expect(root.container.queryAll((node) => node.type === "CameraView")[0]?.props.enableTorch).toBe(
    true,
  );
  act(() => root.unmount());
});

it("asks for the camera on opening, but not when a code is already there", () => {
  const scan = render();
  expect(camera.options).toHaveBeenLastCalledWith({ request: true });
  act(() => scan.unmount());

  const linked = render({ computer: "MacBook Pro" } as AddDeviceCode);
  expect(camera.options).toHaveBeenLastCalledWith({ request: false });
  act(() => linked.unmount());
});

it("draws the permission button in dark colors on the black viewfinder", () => {
  const root = render();
  const button = root.container.queryAll((node) => node.type === "Button")[0];
  expect(button?.parent?.props.style).toContain(themeVarStyles.ios.dark);
  act(() => root.unmount());
});
