import type { TerminalGrid } from "@sigo/terminals/contract";
import { act } from "react";
import { createRoot, type Root } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSizeClaim } from "./terminal-observer-claim.ts";
import type { ObserverControlState } from "./terminal-observer-surface.ts";

vi.mock("expo", () => ({ requireNativeView: () => "NativeTerminal" }));

const phone: TerminalGrid = { cols: 46, rows: 40 };
const computer: TerminalGrid = { cols: 200, rows: 50 };
const self: ObserverControlState = { owner: "self", writable: true };
const other: ObserverControlState = { owner: "other", writable: false };

type Props = Parameters<typeof useSizeClaim>[0];

describe("useSizeClaim", () => {
  let root: Root;
  let opening: boolean;
  const claimSize = vi.fn<() => Promise<boolean>>();

  function Probe(props: Props) {
    opening = useSizeClaim(props);
    return null;
  }

  let props: Props;
  async function render(next: Partial<Props>) {
    props = { ...props, ...next };
    await act(async () => root.render(<Probe {...props} />));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    claimSize.mockReset().mockResolvedValue(true);
    root = createRoot();
    props = {
      watching: true,
      control: undefined,
      status: "connecting",
      ptyGrid: undefined,
      observedGrid: undefined,
      typing: false,
      claimSize,
      onAnswered: () => undefined,
    };
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it("claims once on opening, before the first screen, and hides the screen until it has this device's size", async () => {
    await render({ control: other });
    expect(claimSize).not.toHaveBeenCalled();
    await render({ ptyGrid: phone });
    expect(claimSize).toHaveBeenCalledTimes(1);

    await render({ status: "observing", control: self, observedGrid: computer });
    expect(opening).toBe(true);
    await render({ observedGrid: phone });
    expect(opening).toBe(false);
    expect(claimSize).toHaveBeenCalledTimes(1);
  });

  it("does not take the size back after a reconnect or a return to the foreground", async () => {
    await render({ control: self, ptyGrid: phone, status: "observing", observedGrid: phone });
    claimSize.mockClear();
    await render({ control: other, observedGrid: computer });
    await render({ watching: false });
    await render({ watching: true });
    await render({ status: "reconnecting", control: undefined });
    await render({ status: "observing", control: other });
    expect(claimSize).not.toHaveBeenCalled();
    expect(opening).toBe(false);
  });

  it("claims again when the keyboard rises for the terminal", async () => {
    await render({ control: self, ptyGrid: phone, status: "observing", observedGrid: phone });
    claimSize.mockClear();
    await render({ control: other, observedGrid: computer });
    await render({ typing: true });
    expect(claimSize).toHaveBeenCalledTimes(1);

    // A reconnect under the raised keyboard is no new attention; raising it again is.
    await render({ status: "reconnecting", control: undefined });
    await render({ status: "observing", control: other });
    expect(claimSize).toHaveBeenCalledTimes(1);
    await render({ typing: false });
    await render({ typing: true });
    expect(claimSize).toHaveBeenCalledTimes(2);
  });

  it("asks again on the next connection when the first one ended before the answer", async () => {
    claimSize.mockResolvedValueOnce(false);
    await render({ control: other, ptyGrid: phone });
    await render({ control: undefined, status: "reconnecting" });
    await render({ control: other });
    expect(claimSize).toHaveBeenCalledTimes(2);
  });

  it("waits for a page that is not in view", async () => {
    await render({ watching: false, control: other, ptyGrid: phone });
    expect(claimSize).not.toHaveBeenCalled();
    await render({ watching: true });
    expect(claimSize).toHaveBeenCalledTimes(1);
  });

  it("shows the screen as it is when the claim is refused or takes too long", async () => {
    await render({ control: other, ptyGrid: phone, status: "observing", observedGrid: computer });
    expect(opening).toBe(false);

    act(() => root.unmount());
    root = createRoot();
    claimSize.mockReturnValue(new Promise(() => undefined));
    await render({});
    expect(opening).toBe(true);
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(opening).toBe(false);
  });
});
