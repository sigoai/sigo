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
function setup(
  recovery: boolean,
  initialPty: { cols: number; rows: number } = { cols: 80, rows: 24 },
) {
  let pty = initialPty;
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
    pty: () => pty,
    drawn: () => ({ cols: 80, rows: 24 }),
    reportReady: vi.fn(),
  });
  attention.followLayout({ cols: 100, rows: 30 });
  /** Core reports a new PTY size (from this client's resize or another core viewer's). */
  const sized = (grid: { cols: number; rows: number }) => {
    pty = grid;
    attention.ptySized(grid);
  };
  attention.ptySized(initialPty);
  return { attention, mount, viewer, gated, sized };
}

describe("LocalVtAttention 恢复门控（SIGO-257，移植到数据通道）", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("user attention takes control once the first control state arrives", () => {
    const { attention, mount, gated } = setup(false);
    attention.claim("user");
    expect(mount.take).not.toHaveBeenCalled();
    attention.control(control("none"));
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
    expect(gated).toEqual([]);
  });

  it("allows new input after the worker aborts the pending take", () => {
    const { attention, mount, viewer, gated } = setup(true);
    viewer.painted = true;
    attention.claim("user");
    attention.control(control("none"));
    expect(attention.taking).toBe(true);
    attention.takeAborted(1);
    expect(gated).toEqual([true, false]);
    expect(attention.takeForInput()).toBe(2);
    attention.takeAborted(1);
    expect(attention.taking).toBe(true);
    expect(mount.take).toHaveBeenCalledTimes(2);
  });

  it("恢复期间别的设备持有输入权时不抢，画面与控制状态到齐后解除门控", () => {
    const { attention, mount, viewer, gated } = setup(true);
    expect(gated).toEqual([true]);
    // Control state not arrived yet: hold attention claim without taking control.
    attention.claim("user");
    expect(mount.take).not.toHaveBeenCalled();

    attention.control(control("other"));
    expect(mount.take).not.toHaveBeenCalled();
    // First frame not painted yet: still gated.
    expect(gated).toEqual([true]);

    viewer.painted = true;
    attention.claim("user");
    expect(mount.take).not.toHaveBeenCalled();
    expect(gated).toEqual([true, false]);

    // Only take control on user input after the gate opens.
    attention.takeForInput();
    expect(mount.take).toHaveBeenCalledTimes(1);
  });

  it("恢复期间无人持有时，第一份控制状态到达后兑现留着的接管，回执后解除门控", () => {
    const { attention, mount, viewer, gated } = setup(true);
    viewer.painted = true;
    attention.claim("user");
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

describe("LocalVtAttention follows herdr-app: user attention claims, passive events never steal", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("passive attention fills a vacant terminal", () => {
    const { attention, mount } = setup(false);
    attention.control(control("none"));
    attention.claim("passive");
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
  });

  it("passive attention leaves a vacant terminal alone after another viewer resized it", () => {
    const { attention, mount, sized } = setup(false);
    attention.control(control("none"));
    sized({ cols: 57, rows: 19 });
    attention.claim("passive");
    expect(mount.take).not.toHaveBeenCalled();
    attention.claim("user");
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
  });

  it("passive attention does not take from another device; user attention does", () => {
    const { attention, mount } = setup(false);
    attention.control(control("other"));
    attention.claim("passive");
    expect(mount.take).not.toHaveBeenCalled();
    attention.claim("user");
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
  });

  it("a held user claim outranks the passive claim made when the view mounts", () => {
    const { attention, mount } = setup(false);
    attention.claim("user");
    attention.claim("passive");
    attention.control(control("none"));
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
  });

  it("yields the grid to another core viewer until the user attends again", () => {
    const { attention, mount, sized } = setup(false, { cols: 100, rows: 30 });
    attention.control(control("self"));
    // Herdr App resizes the PTY to its own pane.
    sized({ cols: 90, rows: 20 });
    attention.followLayout({ cols: 101, rows: 30 });
    attention.claim("passive");
    expect(mount.resize).not.toHaveBeenCalled();
    // A click or focus on this pane re-sends RESIZE, which wins the grid back at the core.
    attention.claim("user");
    expect(mount.resize).toHaveBeenCalledExactlyOnceWith(101, 30);
  });

  it("typing takes the grid back from another core viewer", () => {
    const { attention, mount, sized } = setup(false, { cols: 100, rows: 30 });
    attention.control(control("self"));
    sized({ cols: 90, rows: 20 });
    expect(attention.takeForInput()).toBeUndefined();
    expect(mount.resize).toHaveBeenCalledExactlyOnceWith(100, 30);
  });

  it("keeps following layout after its own resize lands", () => {
    const { attention, mount, sized } = setup(false, { cols: 100, rows: 30 });
    attention.control(control("self"));
    attention.followLayout({ cols: 110, rows: 30 });
    expect(mount.resize).toHaveBeenCalledExactlyOnceWith(110, 30);
    sized({ cols: 110, rows: 30 });
    attention.followLayout({ cols: 120, rows: 30 });
    expect(mount.resize).toHaveBeenLastCalledWith(120, 30);
  });

  it("the first size report after mounting is the existing size, not another viewer's", () => {
    const { attention, mount } = setup(false);
    attention.reset();
    attention.control(control("self"));
    attention.ptySized({ cols: 90, rows: 20 });
    attention.followLayout({ cols: 110, rows: 30 });
    expect(mount.resize).toHaveBeenLastCalledWith(110, 30);
  });

  it("a late report for an earlier resize of its own is not foreign", () => {
    const { attention, mount, sized } = setup(false, { cols: 100, rows: 30 });
    attention.control(control("self"));
    attention.followLayout({ cols: 110, rows: 30 });
    attention.followLayout({ cols: 120, rows: 30 });
    sized({ cols: 110, rows: 30 });
    attention.followLayout({ cols: 130, rows: 30 });
    expect(mount.resize).toHaveBeenLastCalledWith(130, 30);
  });

  it("a Tab switch takes a terminal another device holds only for the focused pane", () => {
    const { attention, mount } = setup(false);
    attention.control(control("other"));
    expect(attention.prepareRedraw(new AbortController().signal, false)).toBeUndefined();
    expect(mount.take).not.toHaveBeenCalled();
    expect(attention.prepareRedraw(new AbortController().signal, true)).toBeInstanceOf(Promise);
    expect(mount.take).toHaveBeenCalledExactlyOnceWith(100, 30);
  });
});
