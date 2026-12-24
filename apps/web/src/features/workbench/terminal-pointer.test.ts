import { MOUSE_ACTION } from "@sigo/terminal-engine/parser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TerminalPointer, type TerminalPointerOptions } from "./terminal-pointer.ts";

// The rules are tested in crates/sigo-terminal-input, and with a real browser and program in
// tooling/tests/web-terminal-pointer.spec.ts. Here every cell is 10 by 20 pixels.
let tracking: boolean;
let log: string[];
let host: HTMLElement;
let pointer: TerminalPointer;
const wheel = vi.fn<TerminalPointerOptions["rules"]["wheel"]>();
const link = vi.fn<TerminalPointerOptions["link"]>();

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  tracking = false;
  log = [];
  link.mockResolvedValue(undefined);
  wheel.mockReturnValue({ kind: "none" });
  host = document.createElement("div");
  document.body.replaceChildren(host);
  Object.defineProperties(host, { clientWidth: { value: 800 }, clientHeight: { value: 480 } });
  host.getBoundingClientRect = () => new DOMRect(0, 0, 800, 480);
  host.addEventListener("click", () => log.push("take control"));
  pointer = new TerminalPointer({
    host,
    mac: true,
    rules: {
      wheel,
      mouse: (_action, button, mods) => (tracking && (mods & 1) === 0 ? button : undefined),
      reset: () => log.push("reset"),
    },
    place: (x, y) => ({ line: 100 + Math.floor(y / 20), col: Math.floor(x / 10), x, y }),
    cell: () => ({ cellWidth: 10, cellHeight: 20 }),
    selection: {
      press: ({ line, col }, unit) => log.push(`press ${line}:${col} ${unit}`),
      extend: ({ line, col }) => log.push(`extend ${line}:${col}`),
      release: () => log.push("release"),
    },
    link,
    hovered: (found) => log.push(`hover ${found ? `${found.line} ${found.url}` : "nothing"}`),
    open: (url) => log.push(`open ${url}`),
    report: ({ action, button, x, y }, press) =>
      log.push(`report ${action} ${button} ${x},${y}${press ? " press" : ""}`),
    send: (bytes) => log.push(`send ${bytes.length}`),
  });
});

afterEach(() => {
  pointer.dispose();
  vi.useRealTimers();
});

const at = (x: number, y: number, init: MouseEventInit = {}) => ({
  bubbles: true,
  cancelable: true,
  clientX: x,
  clientY: y,
  ...init,
});
const send = (type: string, init: MouseEventInit, target: EventTarget = host) => {
  const event = new MouseEvent(type, init);
  target.dispatchEvent(event);
  return event;
};
const settle = () => vi.advanceTimersByTimeAsync(0);

test("a drag selects, and the number of clicks chooses how much", () => {
  send("mousedown", at(15, 25, { detail: 1 }));
  send("mousemove", at(45, 65, { buttons: 1 }));
  send("mouseup", at(45, 65));
  send("mousedown", at(15, 25, { detail: 2 }));
  send("mouseup", at(15, 25));
  send("mousedown", at(15, 25, { detail: 3 }));
  send("mouseup", at(15, 25));
  send("mousedown", at(15, 25, { detail: 1, altKey: true }));
  expect(log).toEqual([
    "press 101:1 character",
    "extend 103:4",
    "release",
    "press 101:1 word",
    "release",
    "press 101:1 line",
    "release",
    "press 101:1 rectangle",
  ]);
});

test("a drag past the edge scrolls and selects on until the button is up", () => {
  send("mousedown", at(15, 25, { detail: 1 }));
  host.scrollTop = 200;
  send("mousemove", at(15, -30, { buttons: 1 }), window);
  vi.advanceTimersByTime(120);
  expect(host.scrollTop).toBe(140);
  send("mouseup", at(15, -30), window);
  vi.advanceTimersByTime(400);
  expect(host.scrollTop).toBe(140);
  expect(log.at(-1)).toBe("release");
});

test("a program that tracks the mouse gets the events, and Shift keeps them here", () => {
  tracking = true;
  send("mousedown", at(15, 25, { detail: 1 }));
  send("mousemove", at(25, 25, { buttons: 1 }));
  send("mouseup", at(25, 25), window);
  expect(send("mousedown", at(5, 5, { button: 2, detail: 1 })).defaultPrevented).toBe(true);
  expect(send("contextmenu", at(5, 5, { button: 2 })).defaultPrevented).toBe(true);
  send("mouseup", at(5, 5, { button: 2 }));
  send("mousedown", at(15, 25, { detail: 1, shiftKey: true }));
  expect(log).toEqual([
    `report ${MOUSE_ACTION.press} 1 15,25 press`,
    `report ${MOUSE_ACTION.motion} 0 25,25`,
    `report ${MOUSE_ACTION.release} 1 25,25`,
    `report ${MOUSE_ACTION.press} 2 5,5 press`,
    `report ${MOUSE_ACTION.release} 2 5,5`,
    "press 101:1 character",
  ]);
});

test("Command-click opens a link and does not take control", async () => {
  link.mockResolvedValue({ url: "https://sigo.dev/", startCol: 0, endCol: 9 });
  send("mousedown", at(15, 25, { detail: 1, metaKey: true }));
  send("mouseup", at(15, 25, { metaKey: true }));
  send("click", at(15, 25, { metaKey: true }));
  await settle();
  expect(log).toEqual(["open https://sigo.dev/"]);
  send("click", at(15, 25));
  expect(log).toEqual(["open https://sigo.dev/", "take control"]);
});

test("the pointer shows the link it is on, and only the last one it reached", async () => {
  link.mockImplementation(({ col }) =>
    Promise.resolve({ url: `https://${col}`, startCol: col, endCol: col }),
  );
  send("mousemove", at(15, 25));
  send("mousemove", at(25, 25));
  await settle();
  send("mousemove", at(26, 26));
  send("mouseleave", at(900, 25));
  expect(log).toEqual(["hover 101 https://2", "hover nothing"]);
  expect(link).toHaveBeenCalledTimes(2);
});

test("the wheel follows the rules, and Shift scrolls the history", () => {
  const turn = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", at(15, 25, init));
    host.dispatchEvent(event);
    return event.defaultPrevented;
  };
  wheel.mockReturnValue({ kind: "buttons", data: Uint8Array.of(5, 5) });
  expect(turn({ deltaY: 6, deltaMode: 1 })).toBe(true);
  expect(wheel).toHaveBeenLastCalledWith(0, 2, true, true, 0, 10, 20);
  wheel.mockReturnValue({ kind: "keys", data: Uint8Array.of(27, 79, 66) });
  expect(turn({ deltaY: 40 })).toBe(true);
  expect(wheel).toHaveBeenLastCalledWith(0, 40, false, false, 0, 10, 20);
  wheel.mockReturnValue({ kind: "scroll" });
  expect(turn({ deltaY: 40 })).toBe(false);
  expect(host.scrollTop).toBe(0);
  expect(turn({ deltaX: 40, shiftKey: true })).toBe(true);
  expect(host.scrollTop).toBe(40);
  expect(turn({ deltaY: 40, ctrlKey: true })).toBe(false);
  expect(log).toEqual(["report 0 5 15,25", "report 0 5 15,25", "send 3"]);
});
