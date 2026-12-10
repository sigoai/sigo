import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ViewerConnection } from "../terminal-session-types.ts";
import type { LocalMount, LocalMountEvent } from "./local-channel.ts";
import { LocalVtAttention } from "./local-vt-attention.ts";

type ControlEvent = Extract<LocalMountEvent, { t: "control" }>;

function control(owner: ControlEvent["owner"], takeId = 0, take: ControlEvent["take"] = "none") {
  return {
    t: "control",
    mountId: 1,
    epoch: 1,
    takeId,
    take,
    owner,
    ...(owner === "other" && { holder: { kind: "computer" as const } }),
    viewers: [],
  } as ControlEvent;
}

/** A visible, laid-out pane: takeover only checks whether `mount.take` was called. */
function setup(recovery: boolean) {
  let nextTake = 0;
  const mount = {
    take: vi.fn(() => (nextTake += 1)),
    setVisible: vi.fn(),
    resize: vi.fn(),
    presize: vi.fn(() => (nextTake += 1)),
    redraw: vi.fn(),
    capture: vi.fn(),
  } as unknown as LocalMount & {
    take: ReturnType<typeof vi.fn>;
    presize: ReturnType<typeof vi.fn>;
    capture: ReturnType<typeof vi.fn>;
  };
  const viewport = document.createElement("div");
  Object.defineProperty(viewport, "clientWidth", { value: 800 });
  const viewer = {
    visible: true,
    painted: false,
    terminal: { cellSize: { width: 8, height: 16 }, cols: 80, rows: 24, setVisible: vi.fn() },
  } as unknown as ViewerConnection;
  const gated: boolean[] = [];
  const attention = new LocalVtAttention({
    viewer,
    signal: new AbortController().signal,
    viewport: () => viewport,
    host: () => null,
    setError: vi.fn(),
    setNotice: vi.fn(),
    reportViewers: vi.fn(),
    recovery,
    setRecoveryGated: (value) => gated.push(value),
    mount: () => mount,
    pty: () => ({ cols: 80, rows: 24 }),
    drawn: () => ({ cols: 80, rows: 24 }),
    reportReady: vi.fn(),
  });
  attention.followLayout({ cols: 100, rows: 30 });
  return { attention, mount, viewer, gated };
}

describe("LocalVtAttention 恢复门控（SIGO-257，移植到数据通道）", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("非恢复挂载获得注意即接管", () => {
    const { attention, mount, gated } = setup(false);
    attention.claim(true);
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
    expect(gated).toEqual([]);
  });

  it("恢复期间别的设备持有输入权时不抢，画面与控制状态到齐后解除门控", () => {
    const { attention, mount, viewer, gated } = setup(true);
    expect(gated).toEqual([true]);
    // Control state not arrived yet: hold attention claim without taking control.
    attention.claim(true);
    expect(mount.take).not.toHaveBeenCalled();

    attention.control(control("other"));
    expect(mount.take).not.toHaveBeenCalled();
    // First frame not painted yet: still gated.
    expect(gated).toEqual([true]);

    viewer.painted = true;
    attention.claim(true);
    expect(mount.take).not.toHaveBeenCalled();
    expect(gated).toEqual([true, false]);

    // Only take control on user input after the gate opens.
    attention.takeForInput();
    expect(mount.take).toHaveBeenCalledTimes(1);
  });

  it("恢复期间无人持有时，第一份控制状态到达后兑现留着的接管，回执后解除门控", () => {
    const { attention, mount, viewer, gated } = setup(true);
    viewer.painted = true;
    attention.claim(true);
    expect(mount.take).not.toHaveBeenCalled();

    attention.control(control("none"));
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
    // Takeover in flight: keep gate closed.
    expect(gated).toEqual([true]);

    attention.control(control("self", 1, "taken"));
    expect(attention.ownsInput()).toBe(true);
    expect(gated).toEqual([true, false]);
  });
});

describe("LocalVtAttention 点击兜底（SIGO-299 / SIGO-296）", () => {
  it("尺寸不一致且还不知道程序会不会重画：按窗格尺寸改、等重画", () => {
    const { attention, mount } = setup(false);
    const wait = attention.prepareRedraw(new AbortController().signal);
    expect(wait).toBeInstanceOf(Promise);
    expect(mount.redraw).toHaveBeenCalledExactlyOnceWith(100, 30);
  });

  it("程序收到 SIGWINCH 不重画（静态输出）：不等，当帧切过去（尺寸由获得注意的接管去改）", () => {
    const { attention, mount } = setup(false);
    attention.programRedraws(false);
    expect(attention.prepareRedraw(new AbortController().signal)).toBeUndefined();
    expect(mount.redraw).not.toHaveBeenCalled();
  });

  it("程序又会重画了：恢复等待", () => {
    const { attention } = setup(false);
    attention.programRedraws(false);
    attention.programRedraws(true);
    expect(attention.prepareRedraw(new AbortController().signal)).toBeInstanceOf(Promise);
  });
});

describe("LocalVtAttention presize ends a deferred capture (SIGO-524 follow-up M1)", () => {
  function hidden() {
    const parts = setup(false);
    parts.viewer.visible = false;
    return parts;
  }

  it("presizes an unheld background pane without capturing at the old grid", () => {
    const { attention, mount } = hidden();
    attention.control(control("none"));
    void attention.presize({ cols: 100, rows: 30 });
    expect(mount.presize).toHaveBeenCalledExactlyOnceWith(100, 30);
    expect(mount.capture).not.toHaveBeenCalled();
  });

  it("captures at the current grid when the PTY already has the presize grid", () => {
    const { attention, mount } = hidden();
    attention.control(control("none"));
    expect(attention.presize({ cols: 80, rows: 24 })).toBeUndefined();
    expect(mount.presize).not.toHaveBeenCalled();
    expect(mount.capture).toHaveBeenCalledTimes(1);
  });

  it("captures at the current grid when another device holds the terminal", () => {
    const { attention, mount } = hidden();
    attention.control(control("other"));
    expect(attention.presize({ cols: 100, rows: 30 })).toBeUndefined();
    expect(mount.presize).not.toHaveBeenCalled();
    expect(mount.capture).toHaveBeenCalledTimes(1);
  });
});
