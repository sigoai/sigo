import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TerminalInput, typedBytes, type TerminalInputOptions } from "./terminal-input.ts";

// Event orders are Chromium's. The rules themselves are tested in crates/sigo-terminal-input, and with
// a real browser and program in tooling/tests/web-terminal-input.spec.ts.
const rules: TerminalInputOptions["rules"] = {
  physicalKey: (code) => ({ key: code.length, codepoint: 0 }),
  routeKey: (mods) => ((mods & 8) !== 0 ? "shortcut" : (mods & 6) !== 0 ? "key" : "text"),
  routeText: (text, composed, fromKey) => {
    if (!text) return "nothing";
    return fromKey && !composed && /^[ -~]$/.test(text) ? "key" : "commit";
  },
};

let host: HTMLElement;
let element: HTMLTextAreaElement;
let input: TerminalInput;
let typed: string[];
const options = {
  composing: vi.fn<TerminalInputOptions["composing"]>(),
  focused: vi.fn<TerminalInputOptions["focused"]>(),
  entered: vi.fn<TerminalInputOptions["entered"]>(),
  copy: vi.fn<TerminalInputOptions["copy"]>(),
  files: vi.fn<TerminalInputOptions["files"]>(),
};
const policy = {
  mac: true,
  lineEdit: vi.fn<(event: KeyboardEvent) => string | undefined>(),
  forwarded: vi.fn<(event: KeyboardEvent) => boolean>(),
  optionMode: vi.fn<TerminalInputOptions["policy"]["optionMode"]>(),
  optionSideObserved: vi.fn<TerminalInputOptions["policy"]["optionSideObserved"]>(),
  leaves: vi.fn<(event: KeyboardEvent) => boolean>(),
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  policy.mac = true;
  policy.optionMode.mockReturnValue("bothAlt");
  element = document.createElement("textarea");
  host = document.createElement("div");
  host.tabIndex = 0;
  document.body.replaceChildren(host, element);
  typed = [];
  input = new TerminalInput({
    ...options,
    host,
    input: element,
    rules,
    policy,
    typed: (item) =>
      typed.push(
        item.kind === "key"
          ? `key ${item.press.mods}:${item.press.text}${item.press.repeat ? " repeat" : ""}${item.edit ? ` ${item.edit}` : ""}`
          : `${item.kind} ${item.text}`,
      ),
  });
  input.focus();
});

afterEach(() => {
  input.dispose();
  vi.useRealTimers();
});

function keyDown(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    code: `Code${key}`,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  element.dispatchEvent(event);
  return event;
}

function inserted(data: string, inputType = "insertText", isComposing = false) {
  element.value = data;
  element.dispatchEvent(new InputEvent("input", { data, inputType, isComposing }));
}

function compose(...steps: string[]) {
  element.dispatchEvent(new CompositionEvent("compositionstart"));
  for (const data of steps) {
    keyDown("Process", { keyCode: 229 });
    element.dispatchEvent(new CompositionEvent("compositionupdate", { data }));
    inserted(data, "insertCompositionText", true);
  }
}

const commit = (data: string) =>
  element.dispatchEvent(new CompositionEvent("compositionend", { data }));

test("a plain key is typed with the text that arrives, and Chinese punctuation as text", () => {
  expect(keyDown("a").defaultPrevented).toBe(false);
  expect(typed).toEqual([]);
  inserted("a");
  keyDown("a", { repeat: true });
  inserted("a");
  keyDown(".");
  inserted("\u3002");
  // The emoji picker or dictation: no key.
  inserted("!");
  expect(typed).toEqual(["key 0:a", "key 0:a repeat", "text \u3002", "text !"]);
  expect(element.value).toBe("");
});

test("composing types nothing; only the commit does, once", () => {
  compose("n", "ni", "ni h", "ni hao");
  expect(input.isComposing()).toBe(true);
  expect(typed).toEqual([]);
  expect(options.composing).toHaveBeenLastCalledWith({ text: "ni hao", start: 6, length: 0 });
  // Space or a digit chooses the candidate, and belongs to the input method.
  keyDown(" ", { keyCode: 229, isComposing: true });
  inserted("\u4f60\u597d", "insertCompositionText", true);
  commit("\u4f60\u597d");
  // Firefox reports the commit once more.
  inserted("\u4f60\u597d", "insertCompositionText");
  expect(typed).toEqual(["text \u4f60\u597d"]);
  expect(options.composing).toHaveBeenLastCalledWith({ text: "", start: 0, length: 0 });
});

test("a commit keeps its place before what follows at once", () => {
  compose("ni");
  commit("\u4f60");
  keyDown("a");
  inserted("a");
  compose("hao");
  commit("\u597d");
  compose("a");
  commit("\u554a");
  vi.runAllTimers();
  expect(typed).toEqual(["text \u4f60", "key 0:a", "text \u597d", "text \u554a"]);
});

test("Escape cancels a composition and Backspace edits it, without a byte", () => {
  compose("ni", "n");
  keyDown("Backspace", { isComposing: true });
  keyDown("Escape", { isComposing: true });
  commit("");
  expect(typed).toEqual([]);
  // The next Escape and Backspace are for the program.
  expect(keyDown("Escape").defaultPrevented).toBe(true);
  keyDown("Backspace");
  expect(typed).toEqual(["key 0:", "key 0:"]);
});

test("leaving the terminal drops what was composed", () => {
  // Chromium finishes the composition just before the blur event, in the same task.
  compose("ni");
  commit("ni");
  element.blur();
  vi.runAllTimers();
  // Firefox after it.
  input.focus();
  compose("hao");
  element.blur();
  commit("hao");
  vi.runAllTimers();
  expect(typed).toEqual([]);
  expect(options.composing).toHaveBeenLastCalledWith({ text: "", start: 0, length: 0 });
  expect(options.focused.mock.calls).toEqual([[true], [false], [true], [false]]);
});

test("chords go to the program, Command chords to the browser unless the user forwards them", () => {
  keyDown("c", { ctrlKey: true });
  keyDown("\u00e5", { altKey: true });
  expect(keyDown("r", { metaKey: true }).defaultPrevented).toBe(false);
  policy.forwarded.mockReturnValueOnce(true);
  keyDown("k", { metaKey: true });
  policy.lineEdit.mockReturnValueOnce("line-start");
  keyDown("ArrowLeft", { metaKey: true });
  keyDown("Shift", { shiftKey: true });
  expect(typed).toEqual(["key 2:", "key 4:", "key 8:", "key 8: line-start"]);
});

test("Option types characters when the settings say so, for each side", () => {
  policy.optionMode.mockReturnValue("leftAlt");
  keyDown("Alt", { code: "AltRight", altKey: true });
  keyDown("\u00e5", { altKey: true });
  inserted("\u00e5");
  element.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", code: "AltRight" }));
  keyDown("Alt", { code: "AltLeft", altKey: true });
  keyDown("\u00e5", { altKey: true });
  expect(typed).toEqual(["text \u00e5", "key 4:"]);
});

test("Option as Alt sends a dead key, and its accent does not join the next letter", () => {
  // Chrome reports 229 and starts to compose the accent anyway.
  expect(keyDown("Dead", { code: "KeyE", altKey: true, keyCode: 229 }).defaultPrevented).toBe(true);
  compose("\u00b4");
  vi.runAllTimers();
  commit("\u00b4");
  vi.runAllTimers();
  expect(document.activeElement).toBe(element);
  expect(options.focused.mock.calls).toEqual([[true]]);
  keyDown("x");
  inserted("x");
  expect(typed).toEqual(["key 4:", "key 0:x"]);

  // Option that types characters composes: the accent joins the letter.
  policy.optionMode.mockReturnValue("native");
  expect(keyDown("Dead", { code: "KeyE", altKey: true, keyCode: 229 }).defaultPrevented).toBe(
    false,
  );
  compose("\u00b4");
  commit("\u00e9");
  // A dead key without Option, as on a French keyboard.
  policy.optionMode.mockReturnValue("bothAlt");
  keyDown("Dead", { code: "BracketLeft", keyCode: 229 });
  compose("^");
  commit("\u00ea");
  vi.runAllTimers();
  expect(typed.slice(2)).toEqual(["text \u00e9", "text \u00ea"]);
});

test("outside macOS AltGr types its character and the paste chords are the browser's", () => {
  policy.mac = false;
  keyDown("@", { ctrlKey: true, altKey: true, modifierAltGraph: true });
  inserted("@");
  expect(keyDown("v", { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(keyDown("V", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
  expect(typed).toEqual(["key 0:@"]);
  policy.mac = true;
  expect(keyDown("v", { ctrlKey: true }).defaultPrevented).toBe(true);
});

test("the exit key leaves the terminal, except while composing, and Enter comes back", () => {
  policy.leaves.mockReturnValue(true);
  compose("ni");
  keyDown("Escape", { shiftKey: true, isComposing: true });
  expect(document.activeElement).toBe(element);
  commit("");
  expect(keyDown("Escape", { shiftKey: true }).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(host);
  // Enter, or a click, goes back in and takes control.
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
  expect(document.activeElement).toBe(element);
  expect(options.entered).toHaveBeenCalledOnce();
  expect(typed).toEqual([]);
});

test("typed input becomes bytes with the program's modes", () => {
  const shared = {
    lineEditBytes: (_edit: string, flags: number) =>
      flags === 0 ? new Uint8Array([1]) : undefined,
    encodeTextPaste: (text: string, bracketed: boolean) =>
      new TextEncoder().encode(bracketed ? `<${text}>` : text),
  };
  const press = { key: 1, codepoint: 0, mods: 8, repeat: false, text: "" };
  const key = new Uint8Array([9]);
  const modes = { bracketedPaste: true, kittyFlags: 0 };
  const bytes = (item: Parameters<typeof typedBytes>[1]["input"], kittyFlags = 0) => [
    ...typedBytes(shared, { input: item, key, modes: { ...modes, kittyFlags } }),
  ];
  expect(bytes({ kind: "key", press })).toEqual([9]);
  expect(bytes({ kind: "key", press, edit: "line-start" })).toEqual([1]);
  expect(bytes({ kind: "key", press, edit: "line-start" }, 1)).toEqual([9]);
  expect(bytes({ kind: "paste", text: "p" })).toEqual([60, 112, 62]);
  expect(bytes({ kind: "text", text: "\u597d" })).toEqual([0xe5, 0xa5, 0xbd]);
});

test("the copy chord of each platform copies here, and Ctrl+C stays the program's", () => {
  expect(keyDown("c", { metaKey: true }).defaultPrevented).toBe(true);
  expect(options.copy).toHaveBeenCalledOnce();
  policy.mac = false;
  expect(keyDown("C", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
  expect(options.copy).toHaveBeenCalledTimes(2);
  expect(typed).toEqual([]);
  keyDown("c", { ctrlKey: true });
  expect(options.copy).toHaveBeenCalledTimes(2);
  expect(typed).toEqual(["key 2:"]);
});

test("a pasted image goes before its text, and other files only when there is no text", () => {
  const paste = (text: string, ...files: File[]) => {
    const clipboardData = { files, getData: () => text };
    element.dispatchEvent(
      Object.assign(new Event("paste", { cancelable: true }), { clipboardData }),
    );
  };
  const image = new File(["i"], "a.png", { type: "image/png" });
  const other = new File(["o"], "a.pdf", { type: "application/pdf" });
  paste("alt", image);
  paste("name", other);
  paste("", other);
  expect(options.files.mock.calls).toEqual([[[image]], [[other]]]);
  expect(typed).toEqual(["paste name"]);
});
