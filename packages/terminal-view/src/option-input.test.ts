import { afterEach, expect, test, vi } from "vitest";

import { mountForTest, type Mounted } from "./testing/fixture.ts";

const mounted: Mounted[] = [];
afterEach(() => {
  for (const terminal of mounted.splice(0)) terminal.cleanup();
  vi.restoreAllMocks();
});

async function focused(options: Parameters<typeof mountForTest>[0] = {}) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const terminal = await mountForTest(options);
  mounted.push(terminal);
  terminal.view.focus();
  const input = document.activeElement;
  if (!input || !terminal.host.contains(input)) throw new Error("终端输入未聚焦");
  return {
    terminal,
    key(type: string, event: KeyboardEventInit) {
      return input.dispatchEvent(new KeyboardEvent(type, { cancelable: true, ...event }));
    },
    composition(type: string, data: string) {
      input.dispatchEvent(new CompositionEvent(type, { data }));
    },
  };
}

test("macOS 默认把 Option 产生的布局字符原样交给终端编码", async () => {
  const { terminal, key } = await focused();
  key("keydown", { key: "œ", code: "KeyO", altKey: true });
  expect(await terminal.encodeKeys()).toEqual(["œ"]);
});

const optionO = { key: "œ", code: "KeyO", altKey: true };

test.each([0x0b, 0x03])("Kitty %s 对原生 Option 字符保留对称的按下和松开", async (flags) => {
  const { terminal, key } = await focused();
  await terminal.write(`\x1b[>${flags}u`);
  key("keydown", optionO);
  key("keyup", optionO);
  expect(terminal.rawInputs.map(({ key }) => key)).toEqual([
    { action: "press", code: "KeyO", mods: 4, text: "œ" },
    { action: "release", code: "KeyO", mods: 4 },
  ]);
  expect(await terminal.encodeKeys()).toEqual(["\x1b[111;3u", "\x1b[111;3:3u"]);
});

test("单侧只用独立 Option 的侧别，隐藏后旧侧别失效", async () => {
  const { terminal, key } = await focused({
    optionMode: () => "rightAlt",
    optionKey: () => ({ text: "q", unshifted: 113 }),
  });
  const chord = { key: "œ", code: "KeyA", altKey: true, location: 2 };
  const right = { key: "Alt", code: "AltRight", altKey: true };
  key("keydown", chord);
  key("keyup", chord);
  key("keyup", { key: "Shift", code: "ShiftLeft" });
  key("keydown", right);
  key("keydown", chord);
  key("keyup", chord);
  terminal.view.setVisible(false);
  terminal.view.setVisible(true);
  terminal.view.focus();
  key("keydown", chord);
  key("keyup", chord);
  expect(await terminal.encodeKeys()).toEqual(["œ", "", "\x1bq", "", "œ", ""]);
});

test("切到新视图只收到右 Option 时降级，观察到无 Option 后才启用单侧转换", async () => {
  const options = {
    optionMode: () => "rightAlt" as const,
    optionKey: () => ({ text: "o", unshifted: 111 }),
  };
  const left = { key: "Alt", code: "AltLeft", altKey: true };
  const right = { key: "Alt", code: "AltRight", altKey: true };
  const previous = await focused(options);
  previous.key("keydown", left);
  const next = await focused(options);
  next.key("keydown", right);
  next.key("keydown", { ...optionO, location: 2 });
  next.key("keyup", optionO);
  next.key("keyup", right);
  next.key("keyup", { ...left, altKey: false });
  next.key("keydown", right);
  next.key("keydown", optionO);
  next.key("keyup", optionO);
  expect(await next.terminal.encodeKeys()).toEqual(["œ", "", "\x1bo", ""]);
});

const leftArrow = { key: "ArrowLeft", code: "ArrowLeft", altKey: true };

test("按住传统编辑键连发；失焦后旧连发和松开不会开始新序列", async () => {
  const { terminal, key } = await focused({ legacyEdit: () => "word-left" });
  key("keydown", leftArrow);
  key("keydown", { ...leftArrow, repeat: true });
  terminal.view.blur();
  terminal.view.focus();
  key("keydown", { ...leftArrow, repeat: true });
  key("keyup", leftArrow);
  key("keydown", leftArrow);
  key("keyup", leftArrow);
  expect(await terminal.encodeKeys()).toEqual(["\x1bb", "\x1bb", "", "\x1bb", ""]);
});

test.each([
  [{ altKey: true }, "delete-word"],
  [{ metaKey: true }, "delete-line"],
] as const)("保持退格归属，修饰松开或 AltGr、IME 介入时暂停编辑连发", async (mods, edit) => {
  const { terminal, key, composition } = await focused({
    legacyEdit: () => edit,
    allowHostKey: () => true,
  });
  const backspace = { key: "Backspace", code: "Backspace" };
  key("keydown", { ...backspace, ...mods });
  key("keydown", { ...backspace, ...mods, repeat: true });
  key("keydown", { ...backspace, repeat: true });
  key("keydown", { ...backspace, ...mods, modifierAltGraph: true, repeat: true });
  composition("compositionstart", "");
  key("keydown", { ...backspace, ...mods, repeat: true });
  composition("compositionend", "é");
  key("keydown", { ...backspace, ...mods, repeat: true });
  key("keyup", backspace);
  expect(
    terminal.rawInputs.flatMap(({ key }) => (key ? [[key.action, key.legacyEdit]] : [])),
  ).toEqual([
    ["press", edit],
    ["repeat", edit],
    ["repeat", undefined],
    ["repeat", undefined],
    ["repeat", edit],
    ["release", edit],
  ]);
  expect(terminal.rawInputs.filter(({ kind }) => kind === "text").map(({ data }) => data)).toEqual([
    "é",
  ]);
});

test("启用增强协议时保留原始 Option 方向键", async () => {
  const { terminal, key } = await focused({ legacyEdit: () => "word-left" });
  await terminal.write("\x1b[>11u");
  key("keydown", leftArrow);
  key("keydown", { ...leftArrow, repeat: true });
  key("keyup", leftArrow);
  expect(
    terminal.rawInputs.map(({ key }) => [key?.action, key?.code, key?.mods, key?.legacyEdit]),
  ).toEqual([
    ["press", "ArrowLeft", 4, undefined],
    ["repeat", "ArrowLeft", 4, undefined],
    ["release", "ArrowLeft", 4, undefined],
  ]);
});

test("编辑绑定不能占用 AltGr 产字、重音死键或 IME 确认", async () => {
  const { terminal, key, composition } = await focused({ legacyEdit: () => "delete-word" });
  key("keydown", { key: "€", code: "KeyE", ctrlKey: true, altKey: true, modifierAltGraph: true });
  key("keyup", { key: "e", code: "KeyE" });
  expect(key("keydown", { key: "Dead", code: "KeyE", altKey: true })).toBe(true);
  composition("compositionstart", "");
  key("keydown", { key: "Backspace", code: "Backspace", altKey: true });
  composition("compositionend", "é");
  expect(await terminal.encodeKeys()).toEqual(["€", ""]);
  expect(terminal.inputs.map(({ data }) => data)).toEqual(["€", "é"]);
});
