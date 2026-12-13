import { act, useState } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const { handlers, platform } = vi.hoisted(() => ({
  handlers: [] as { handler: () => boolean; active: boolean }[],
  platform: { current: "ios" } as { current: "ios" | "android" },
}));

vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: vi.fn((_event: string, handler: () => boolean) => {
      const entry = { handler, active: true };
      handlers.push(entry);
      return {
        remove: () => {
          entry.active = false;
          const index = handlers.indexOf(entry);
          if (index !== -1) handlers.splice(index, 1);
        },
      };
    }),
  },
  StyleSheet: {
    absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
    create: <T,>(styles: T) => styles,
  },
  Platform: { OS: "ios", Version: "26.0" },
  Text: "Text",
  View: "View",
}));

vi.mock("../platform/theme/themeState.ts", () => ({
  useMobilePlatform: () => platform.current,
}));

import { Text } from "react-native";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { ScreenModal, ScreenModalHostProvider, ScreenModalOutlet } from "./screen-modal.tsx";

afterEach(() => {
  handlers.length = 0;
  platform.current = "ios";
});

function dispatchBack(): boolean {
  for (const entry of handlers.toReversed()) {
    if (entry.active && entry.handler()) return true;
  }
  return false;
}

describe("ScreenModal", () => {
  it("portals a modal ScreenStackItem into the root ScreenStack Outlet and updates in place without unmounting", () => {
    const onDismiss = vi.fn();
    let setLabel: ((next: string) => void) | undefined;
    let setOpen: ((next: boolean) => void) | undefined;

    function Host() {
      const [open, _setOpen] = useState(true);
      const [label, _setLabel] = useState("Initial");
      setOpen = _setOpen;
      setLabel = _setLabel;
      return (
        <ScreenModalHostProvider>
          <ScreenStack>
            <ScreenStackItem screenId="root" activityState={2}>
              {open && (
                <ScreenModal screenId="demo-modal" presentation="pageSheet" onDismiss={onDismiss}>
                  <Text>{label}</Text>
                </ScreenModal>
              )}
            </ScreenStackItem>
            <ScreenModalOutlet />
          </ScreenStack>
        </ScreenModalHostProvider>
      );
    }

    const root = createRoot({ textComponentTypes: ["Text"] });
    act(() => root.render(<Host />));

    const stackItems = () => root.container.queryAll(({ type }) => type === "ScreenStackItem");
    expect(stackItems().map((item) => item.props.screenId)).toEqual(["root", "demo-modal"]);
    const modalItem = stackItems()[1];
    expect(modalItem?.props.stackPresentation).toBe("pageSheet");
    expect(modalItem?.props.gestureEnabled).toBe(true);
    expect(root.container.queryAll(({ type }) => type === "Text")[0]?.props.children).toBe(
      "Initial",
    );

    // Updating children re-renders the outlet entry in place without dropping the modal item.
    act(() => setLabel?.("Updated"));
    expect(stackItems().map((item) => item.props.screenId)).toEqual(["root", "demo-modal"]);
    expect(root.container.queryAll(({ type }) => type === "Text")[0]?.props.children).toBe(
      "Updated",
    );

    // Native iOS swipe-down dismissal forwards to onDismiss.
    act(() => stackItems()[1]?.props.onDismissed());
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Unmounting ScreenModal removes the modal ScreenStackItem from the root stack.
    act(() => setOpen?.(false));
    expect(stackItems().map((item) => item.props.screenId)).toEqual(["root"]);
    act(() => root.unmount());
  });

  it("handles Android hardware back via onHardwareBack before closing and presents fullScreenModal", () => {
    platform.current = "android";
    const parentBack = vi.fn(() => true);
    handlers.push({ handler: parentBack, active: true });
    const onDismiss = vi.fn();
    let innerOpen = true;

    const root = createRoot({ textComponentTypes: ["Text"] });
    act(() =>
      root.render(
        <ScreenModal
          screenId="android-modal"
          presentation="pageSheet"
          onDismiss={onDismiss}
          onHardwareBack={() => {
            if (!innerOpen) return false;
            innerOpen = false;
            return true;
          }}
        >
          <Text>Body</Text>
        </ScreenModal>,
      ),
    );

    const item = root.container.queryAll(({ type }) => type === "ScreenStackItem")[0];
    expect(item?.props.stackPresentation).toBe("fullScreenModal");
    expect(item?.props.gestureEnabled).toBe(false);

    // First back press pops inner subpage without closing modal or firing parentBack.
    let handled = false;
    act(() => {
      handled = dispatchBack();
    });
    expect(handled).toBe(true);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(parentBack).not.toHaveBeenCalled();

    // Second back press closes modal without falling through to parentBack.
    handled = false;
    act(() => {
      handled = dispatchBack();
    });
    expect(handled).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(parentBack).not.toHaveBeenCalled();

    act(() => root.unmount());
  });
});
