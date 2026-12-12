import { describe, expect, it } from "vitest";

import {
  INITIAL_INPUT_WAY_STATE,
  reduceInputWay,
  type InputWayEvent,
  type InputWayState,
} from "./terminal-input-way-machine.ts";

const enterProgram: InputWayEvent = { type: "screen", alternate: true };
const leaveProgram: InputWayEvent = { type: "screen", alternate: false };
const attachKeyboard: InputWayEvent = { type: "hardwareKeyboard", connected: true };
const detachKeyboard: InputWayEvent = { type: "hardwareKeyboard", connected: false };
const chooseBox: InputWayEvent = { type: "manual", way: "messageBox" };
const chooseTyping: InputWayEvent = { type: "manual", way: "directTyping" };

/** The way of typing after each event, starting from a fresh pane. */
function ways(events: readonly InputWayEvent[], start: InputWayState = INITIAL_INPUT_WAY_STATE) {
  const seen: string[] = [];
  let state = start;
  for (const event of events) {
    state = reduceInputWay(state, event);
    seen.push(state.way);
  }
  return seen;
}

describe("input way state machine", () => {
  it("starts in the Message box at a shell prompt", () => {
    expect(INITIAL_INPUT_WAY_STATE.way).toBe("messageBox");
    expect(ways([leaveProgram])).toEqual(["messageBox"]);
  });

  it("switches to Direct typing in a full-screen program and back when it exits", () => {
    expect(ways([enterProgram, leaveProgram])).toEqual(["directTyping", "messageBox"]);
  });

  it("returns to the way chosen by hand before the program started", () => {
    expect(ways([chooseTyping, enterProgram, leaveProgram])).toEqual([
      "directTyping",
      "directTyping",
      "directTyping",
    ]);
  });

  it("keeps a manual switch made inside a full-screen program after it exits", () => {
    expect(ways([enterProgram, chooseBox, leaveProgram])).toEqual([
      "directTyping",
      "messageBox",
      "messageBox",
    ]);
    expect(ways([enterProgram, chooseBox, chooseTyping, leaveProgram])).toEqual([
      "directTyping",
      "messageBox",
      "directTyping",
      "directTyping",
    ]);
  });

  it("switches automatically again in the next full-screen program after an override", () => {
    expect(ways([enterProgram, chooseBox, leaveProgram, enterProgram, leaveProgram])).toEqual([
      "directTyping",
      "messageBox",
      "messageBox",
      "directTyping",
      "messageBox",
    ]);
  });

  it("ignores repeated screen reports, so a reconnect into the same program keeps an override", () => {
    expect(ways([enterProgram, chooseBox, enterProgram, enterProgram])).toEqual([
      "directTyping",
      "messageBox",
      "messageBox",
      "messageBox",
    ]);
    expect(ways([leaveProgram, leaveProgram])).toEqual(["messageBox", "messageBox"]);
  });

  it("uses Direct typing when the first report after (re)connecting is already the alternate screen", () => {
    const state = reduceInputWay(INITIAL_INPUT_WAY_STATE, enterProgram);
    expect(state).toMatchObject({
      way: "directTyping",
      alternateScreen: { active: true, overridden: false },
    });
  });

  it("switches to Direct typing while a hardware keyboard is attached and back when detached", () => {
    expect(ways([attachKeyboard, detachKeyboard])).toEqual(["directTyping", "messageBox"]);
  });

  it("keeps a manual switch made while a hardware keyboard is attached after it detaches", () => {
    expect(ways([attachKeyboard, chooseBox, detachKeyboard])).toEqual([
      "directTyping",
      "messageBox",
      "messageBox",
    ]);
    expect(ways([attachKeyboard, chooseBox, detachKeyboard, attachKeyboard])).toEqual([
      "directTyping",
      "messageBox",
      "messageBox",
      "directTyping",
    ]);
  });

  it("stays in Direct typing while either a program or a keyboard still asks for it", () => {
    expect(ways([attachKeyboard, enterProgram, leaveProgram, detachKeyboard])).toEqual([
      "directTyping",
      "directTyping",
      "directTyping",
      "messageBox",
    ]);
    expect(ways([enterProgram, attachKeyboard, detachKeyboard, leaveProgram])).toEqual([
      "directTyping",
      "directTyping",
      "directTyping",
      "messageBox",
    ]);
  });

  it("applies one manual switch to every automatic reason active at that moment", () => {
    expect(ways([attachKeyboard, enterProgram, chooseBox, leaveProgram, detachKeyboard])).toEqual([
      "directTyping",
      "directTyping",
      "messageBox",
      "messageBox",
      "messageBox",
    ]);
  });

  it("lets a new full-screen program switch even when the keyboard was overridden", () => {
    expect(ways([attachKeyboard, chooseBox, enterProgram, leaveProgram])).toEqual([
      "directTyping",
      "messageBox",
      "directTyping",
      "messageBox",
    ]);
  });

  it("keeps a keyboard override after a program that started and ended under it", () => {
    expect(ways([enterProgram, attachKeyboard, chooseBox, detachKeyboard, leaveProgram])).toEqual([
      "directTyping",
      "directTyping",
      "messageBox",
      "messageBox",
      "messageBox",
    ]);
  });

  it("returns the same state object when an event changes nothing", () => {
    const state = reduceInputWay(INITIAL_INPUT_WAY_STATE, leaveProgram);
    expect(state).toBe(INITIAL_INPUT_WAY_STATE);
    expect(reduceInputWay(state, detachKeyboard)).toBe(state);
    const chosen = reduceInputWay(reduceInputWay(state, attachKeyboard), chooseBox);
    expect(reduceInputWay(chosen, chooseBox)).toBe(chosen);
  });
});
