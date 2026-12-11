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
  canPop?: boolean;
  onClosePairing?: () => void;
  onPop?: () => void;
}

const noop = () => undefined;

function Probe({
  enabled = true,
  pairing = false,
  canPop = true,
  onClosePairing = noop,
  onPop = noop,
}: BackProps) {
  useMobileBack({
    enabled,
    pairing,
    canPop,
    onClosePairing,
    onPop,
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
  it("prioritizes pairing > detail stack pop > system", () => {
    expect(mobileBackTarget({ pairing: true, canPop: true })).toBe("close-pairing");
    expect(mobileBackTarget({ pairing: true, canPop: false })).toBe("close-pairing");
    expect(mobileBackTarget({ pairing: false, canPop: true })).toBe("pop");
    expect(mobileBackTarget({ pairing: false, canPop: false })).toBe("system");
  });
});

describe("useMobileBack", () => {
  it("pops the detail stack and consumes back when a detail screen is open", () => {
    const onPop = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe canPop onPop={onPop} />));
    expect(dispatchBack()).toBe(true);
    expect(onPop).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("hands back to the system to exit when on a root tab", () => {
    const onPop = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe canPop={false} onPop={onPop} />));
    expect(dispatchBack()).toBe(false);
    expect(onPop).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("closes the pairing screen before popping any detail stack", () => {
    const onClosePairing = vi.fn();
    const onPop = vi.fn();
    const renderer = createRoot();
    act(() =>
      renderer.render(<Probe pairing canPop onClosePairing={onClosePairing} onPop={onPop} />),
    );
    expect(dispatchBack()).toBe(true);
    expect(onClosePairing).toHaveBeenCalledTimes(1);
    expect(onPop).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("does not register a back handler in iPad split layout", () => {
    const renderer = createRoot();
    act(() => renderer.render(<Probe enabled={false} />));
    expect(handlers).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it("does not re-register on stack changes so later-mounted Settings and Project detail handlers keep priority", () => {
    const onPop = vi.fn();
    const renderer = createRoot();
    act(() => renderer.render(<Probe canPop={false} onPop={onPop} />));
    expect(handlers).toHaveLength(1);

    // Simulate later-mounted Settings / Project detail screens registering their own back handlers.
    const childBack = vi.fn(() => true);
    const child = { handler: childBack, active: true };
    handlers.push(child);

    // Changing stack depth must not re-order the shell handler behind child screens.
    act(() => renderer.render(<Probe canPop onPop={onPop} />));
    expect(handlers).toHaveLength(2);
    expect(dispatchBack()).toBe(true);
    expect(childBack).toHaveBeenCalledTimes(1);
    expect(onPop).not.toHaveBeenCalled();

    // Once the child screen closes, the shell handler pops the detail stack.
    handlers.splice(handlers.indexOf(child), 1);
    expect(dispatchBack()).toBe(true);
    expect(onPop).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
    expect(handlers).toHaveLength(0);
  });

  it("stops handling back after unmount", () => {
    const renderer = createRoot();
    act(() => renderer.render(<Probe />));
    act(() => renderer.unmount());
    expect(dispatchBack()).toBe(false);
  });
});
