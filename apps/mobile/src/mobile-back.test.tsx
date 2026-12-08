import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const { handlers } = vi.hoisted(() => ({
  handlers: [] as { handler: () => boolean; active: boolean }[],
}));

vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: vi.fn((_event: string, handler: () => boolean) => {
      const entry = { handler, active: true };
      handlers.push(entry);
      return {
        remove: () => {
          entry.active = false;
          handlers.splice(handlers.indexOf(entry), 1);
        },
      };
    }),
  },
}));

import { mobileBackTarget, useMobileBack } from "./mobile-back.ts";

interface BackProps {
  enabled?: boolean;
  pairing?: boolean;
  hasTerminal?: boolean;
  overlay?: boolean;
  onClosePairing?: () => void;
  onCloseOverlay?: () => void;
  onOpenInbox?: () => void;
}

const noop = () => undefined;

function Probe({
  enabled = true,
  pairing = false,
  hasTerminal = true,
  overlay = false,
  onClosePairing = noop,
  onCloseOverlay = noop,
  onOpenInbox = noop,
}: BackProps) {
  useMobileBack({
    enabled,
    pairing,
    hasTerminal,
    overlay,
    onClosePairing,
    onCloseOverlay,
    onOpenInbox,
  });
  return null;
}

/** Simulate React Native back dispatch: the most recently registered screen receives it first and consumes it by returning true. */
function dispatchBack(): boolean {
  for (const entry of handlers.toReversed()) {
    if (entry.active && entry.handler()) return true;
  }
  return false;
}

afterEach(() => {
  handlers.length = 0;
});

describe("mobileBackTarget", () => {
  it("扫码页 > 盖层回终端 > 终端回 Inbox > 交系统", () => {
    expect(mobileBackTarget({ pairing: true, hasTerminal: true, overlay: false })).toBe(
      "close-pairing",
    );
    expect(mobileBackTarget({ pairing: false, hasTerminal: true, overlay: true })).toBe(
      "close-overlay",
    );
    expect(mobileBackTarget({ pairing: false, hasTerminal: true, overlay: false })).toBe(
      "open-inbox",
    );
    expect(mobileBackTarget({ pairing: false, hasTerminal: false, overlay: false })).toBe("system");
  });
});

describe("useMobileBack", () => {
  it("终端在前台时回 Inbox 并消费事件", () => {
    const onOpenInbox = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe onOpenInbox={onOpenInbox} />));
    expect(dispatchBack()).toBe(true);
    expect(onOpenInbox).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("首页盖在终端上时退回终端，不再重复打开 Inbox", () => {
    const onCloseOverlay = vi.fn();
    const onOpenInbox = vi.fn();
    const renderer = createRoot();
    act(() =>
      renderer.render(<Probe overlay onCloseOverlay={onCloseOverlay} onOpenInbox={onOpenInbox} />),
    );
    expect(dispatchBack()).toBe(true);
    expect(onCloseOverlay).toHaveBeenCalledTimes(1);
    expect(onOpenInbox).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("没有终端（冷启动首页）时交系统退出", () => {
    const onOpenInbox = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe hasTerminal={false} onOpenInbox={onOpenInbox} />));
    expect(dispatchBack()).toBe(false);
    expect(onOpenInbox).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("扫码页打开时先关扫码页", () => {
    const onClosePairing = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe pairing onClosePairing={onClosePairing} />));
    expect(dispatchBack()).toBe(true);
    expect(onClosePairing).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("iPad 双栏不注册返回处理", () => {
    const renderer = createRoot();
    act(() => renderer.render(<Probe enabled={false} />));
    expect(handlers).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("盖层变化不重新注册，后挂载的 Spaces 详情 / 设置页仍先消费返回", () => {
    const onCloseOverlay = vi.fn();
    const onOpenInbox = vi.fn();
    const renderer = createRoot();
    act(() =>
      renderer.render(<Probe overlay onCloseOverlay={onCloseOverlay} onOpenInbox={onOpenInbox} />),
    );
    expect(handlers).toHaveLength(1);

    // Simulate later-opened settings / Space detail screens: they register their own back handlers.
    const childBack = vi.fn(() => true);
    const child = { handler: childBack, active: true };
    handlers.push(child);

    // Overlay state changes (e.g., returning and reopening a Terminal) must not re-order the shell back handler behind child screens.
    act(() =>
      renderer.render(
        <Probe overlay={false} onCloseOverlay={onCloseOverlay} onOpenInbox={onOpenInbox} />,
      ),
    );
    expect(handlers).toHaveLength(2);
    expect(dispatchBack()).toBe(true);
    expect(childBack).toHaveBeenCalledTimes(1);
    expect(onOpenInbox).not.toHaveBeenCalled();
    expect(onCloseOverlay).not.toHaveBeenCalled();

    // Once the settings screen closes, the shell back handler takes effect again.
    handlers.splice(handlers.indexOf(child), 1);
    expect(dispatchBack()).toBe(true);
    expect(onOpenInbox).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
    expect(handlers).toHaveLength(0);
  });

  it("卸载后不再吞掉返回", () => {
    const renderer = createRoot();
    act(() => renderer.render(<Probe />));
    act(() => renderer.unmount());
    expect(dispatchBack()).toBe(false);
  });
});
