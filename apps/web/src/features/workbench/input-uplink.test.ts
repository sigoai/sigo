import type { TerminalAction } from "@sigo/terminal-engine/bindings";
import { expect, test } from "vitest";

import { END_OF_PASTE, InputUplink } from "./input-uplink.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const START = "\x1b[200~";
const END = "\x1b[201~";

function setup() {
  const sent: string[] = [];
  const lost: boolean[] = [];
  const program = { pastes: true };
  const uplink = new InputUplink({
    transmit: (action) =>
      sent.push(action.kind === "input" ? new TextDecoder().decode(action.data) : action.kind),
    lost: (openPaste) => lost.push(openPaste),
    programPastes: () => program.pastes,
  });
  let seq = 0;
  const input = (text: string, epoch = 1): TerminalAction => ({
    kind: "input",
    epoch,
    seq: ++seq,
    data: bytes(text),
  });
  return { uplink, sent, lost, program, input };
}

/** Control goes to another device, and the computer refuses what was on its way. */
function loseControl({ uplink }: ReturnType<typeof setup>) {
  uplink.control(undefined);
  for (let seq = 2; seq <= 17; seq += 1) uplink.receipt(seq, false);
}

const take: TerminalAction = { kind: "take", takeId: 2, cols: 80, rows: 24, resume: false };

/** A paste of 40 records, of which the program got the first. */
function cutPaste() {
  const test = setup();
  const { uplink, input } = test;
  uplink.send([input(START), ...Array.from({ length: 38 }, () => input("p")), input(END)]);
  uplink.receipt(1, true);
  return test;
}

test("a paste of a lost epoch stops at once and does not hold up the new take", () => {
  const { uplink, sent, lost, input } = cutPaste();
  uplink.send([input("z"), take]);
  expect(sent).toHaveLength(17);
  uplink.control(undefined);
  expect(sent.slice(17)).toEqual(["take"]);
  expect(lost).toEqual([true]);
  // The computer refuses what was on its way.
  for (let seq = 2; seq <= 17; seq += 1) uplink.receipt(seq, false);
  expect(sent).toHaveLength(18);
  expect(lost).toEqual([true]);

  // Control returns with a new epoch: the paste ends before what the user types.
  uplink.control(3);
  uplink.send([input(END, 3), input("a", 3)]);
  expect(sent.slice(18)).toEqual([END, "a"]);
  expect(new TextDecoder().decode(END_OF_PASTE)).toBe(END);
});

test("input of the epoch in control stays queued through other control records", () => {
  const { uplink, sent, lost } = cutPaste();
  uplink.control(1);
  for (let seq = 2; seq <= 40; seq += 1) uplink.receipt(seq, true);
  expect(sent).toHaveLength(40);
  expect(sent.at(-1)).toBe(END);
  expect(lost).toEqual([]);
});

test("a program that left the paste by itself gets no end marker", () => {
  const modeOff = cutPaste();
  loseControl(modeOff);
  modeOff.program.pastes = false;
  modeOff.uplink.send([modeOff.input(END, 3), modeOff.input("a", 3)]);
  expect(modeOff.sent.slice(17)).toEqual(["a"]);

  // Ctrl+C on the other device: the shell draws a new prompt. The change is split in two.
  const prompt = cutPaste();
  loseControl(prompt);
  prompt.uplink.output(bytes("^C\r\n\x1b[?20"));
  prompt.uplink.output(bytes("04h$ "));
  prompt.uplink.send([prompt.input(END, 3), prompt.input("a", 3)]);
  expect(prompt.sent.slice(17)).toEqual(["a"]);
});

test("a disconnect counts what was not confirmed as lost", () => {
  const { uplink, sent, lost, input } = setup();
  uplink.send([input(START + "text")]);
  uplink.reset();
  expect(lost).toEqual([true]);
  // The whole output comes again, with old mode changes that say nothing about this paste.
  uplink.outputReplayed();
  uplink.output(bytes("\x1b[?2004h"));
  uplink.send([input(END, 3)]);
  expect(sent.at(-1)).toBe(END);

  const idle = setup();
  idle.uplink.send([idle.input("a")]);
  idle.uplink.receipt(1, true);
  idle.uplink.reset();
  expect(idle.lost).toEqual([]);
});

test("an end marker that is split between two records ends the paste", () => {
  const { uplink, lost, input } = setup();
  uplink.send([input(START + "a".repeat(20) + END.slice(0, 3)), input(END.slice(3)), input("b")]);
  uplink.receipt(1, true);
  uplink.receipt(2, true);
  uplink.receipt(3, false);
  expect(lost).toEqual([false]);
});
