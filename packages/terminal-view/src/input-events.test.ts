import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import type { TerminalInput } from "./index.ts";
import { mountForTest } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { canvasOf, cellPoint, click, mouseAt } from "./testing/pointer.ts";

// Semantic input (SIGO-186): the view does not encode inputs itself; keys and mouse simply report "what was pressed",
// and the host encodes them per current terminal modes. Expected values follow W3C KeyboardEvent.code and modifier bitmasks (shift 1, ctrl 2, alt 4).

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

async function focused() {
  mounted = await mountForTest();
  mounted.view.focus();
  return mounted;
}

function keys(m: Mounted, action: "press" | "release" = "press") {
  return m.rawInputs
    .filter((input) => input.kind === "key" && input.key?.action === action)
    .map(({ data, key }) => ({ data, key }));
}

describe("语义化按键", () => {
  test("可打印字符带上文字与不按 Shift 的码点，data 是这次按键打出的字", async () => {
    const m = await focused();
    await userEvent.keyboard("a{Shift>}Z{/Shift}");
    expect(keys(m)).toEqual([
      { data: "a", key: { action: "press", code: "KeyA", mods: 0, text: "a", unshifted: 97 } },
      { data: "Z", key: { action: "press", code: "KeyZ", mods: 1, text: "Z", unshifted: 122 } },
    ]);
  });

  test("功能键与 Ctrl 组合只说按了哪个键，不在视图里编码", async () => {
    const m = await focused();
    await userEvent.keyboard("{ArrowUp}{Control>}c{/Control}{Escape}");
    expect(keys(m)).toEqual([
      { data: "", key: { action: "press", code: "ArrowUp", mods: 0 } },
      { data: "", key: { action: "press", code: "KeyC", mods: 2, text: "c", unshifted: 99 } },
      { data: "", key: { action: "press", code: "Escape", mods: 0 } },
    ]);
  });

  test("原生粘贴按实际字符识别，物理 KeyV 上的其他字符交给终端", async () => {
    const m = await focused();
    const input = m.host.querySelector("textarea");
    if (!input) throw new Error("找不到终端输入框");
    const press = (key: string, code: string) =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key, code, ctrlKey: true, cancelable: true }),
      );
    expect(press("v", "KeyC")).toBe(true);
    expect(press("k", "KeyV")).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "k", code: "KeyV", ctrlKey: true }));
    expect(press("м", "KeyV")).toBe(false);
    expect(keys(m)).toEqual([
      { data: "", key: { action: "press", code: "KeyV", mods: 2, text: "k", unshifted: 107 } },
      { data: "", key: { action: "press", code: "KeyV", mods: 2, unshifted: 1084 } },
    ]);
  });

  test("未消费的 Ctrl+Shift 字母保留 Shift 后的键值和松开码点", async () => {
    const m = await focused();
    const input = document.activeElement;
    if (!input) throw new Error("找不到终端输入框");
    const ctrlC = { code: "KeyC", ctrlKey: true, cancelable: true };
    input.dispatchEvent(new KeyboardEvent("keydown", { ...ctrlC, shiftKey: true, key: "C" }));
    input.dispatchEvent(new KeyboardEvent("keyup", { ...ctrlC, key: "c" }));
    expect(m.rawInputs.map(({ key }) => key)).toEqual([
      { action: "press", code: "KeyC", mods: 3, text: "C", unshifted: 99 },
      { action: "release", code: "KeyC", mods: 2, unshifted: 99 },
    ]);
  });

  test("松开已送出的按键时发 release（kitty 协议报事件类型用），宿主没收的键不发", async () => {
    mounted = await mountForTest({
      shouldHandleKey: (event) => event.key !== "x",
    });
    mounted.view.focus();
    await userEvent.keyboard("{Shift>}{/Shift}ax");
    expect(keys(mounted, "release")).toEqual([
      { data: "", key: { action: "release", code: "KeyA", mods: 0, unshifted: 97 } },
    ]);
    expect(keys(mounted).map(({ key }) => key?.code)).toEqual(["KeyA"]);
  });

  test("⌘ 组合留给宿主，不发任何输入", async () => {
    const m = await focused();
    await userEvent.keyboard("{Meta>}k{/Meta}");
    expect(m.rawInputs).toEqual([]);
  });

  test("明确放行的宿主键保留实际布局码点，同组其他宿主键仍由宿主管理", async () => {
    mounted = await mountForTest({ allowHostKey: (event) => event.key === "и" });
    mounted.view.focus();
    const input = mounted.host.querySelector("textarea");
    if (!input) throw new Error("找不到终端输入框");
    const send = (type: string, key: string, code: string, repeat = false) => {
      input.dispatchEvent(
        new KeyboardEvent(type, { key, code, repeat, metaKey: true, cancelable: true }),
      );
    };
    send("keydown", "и", "KeyB");
    send("keydown", "b", "KeyB", true);
    send("keyup", "b", "KeyB");
    send("keydown", "c", "KeyC");
    send("keyup", "c", "KeyC");
    expect(
      mounted.rawInputs.map(({ key }) => [key?.action, key?.code, key?.mods, key?.unshifted]),
    ).toEqual([
      ["press", "KeyB", 8, 1080],
      ["repeat", "KeyB", 8, 1080],
      ["release", "KeyB", 8, 1080],
    ]);
  });

  test("已发送的按下在宿主判定变化后仍保留连发、松开和事后修饰", async () => {
    let allowed = true;
    mounted = await mountForTest({ shouldHandleKey: () => allowed });
    mounted.view.focus();
    const input = mounted.host.querySelector("textarea");
    if (!input) throw new Error("找不到终端输入框");
    const send = (type: string, options: KeyboardEventInit) =>
      input.dispatchEvent(
        new KeyboardEvent(type, { key: "a", code: "KeyA", cancelable: true, ...options }),
      );
    send("keydown", {});
    allowed = false;
    send("keydown", { repeat: true });
    send("keyup", { metaKey: true, isComposing: true });
    expect(mounted.rawInputs.map(({ key }) => [key?.action, key?.code, key?.mods])).toEqual([
      ["press", "KeyA", 0],
      ["repeat", "KeyA", 0],
      ["release", "KeyA", 8],
    ]);
  });

  test("AltGr 和可疑 Ctrl+Alt 的可打印字作为文本键，松开保留按下的码点", async () => {
    const m = await focused();
    const input = document.activeElement;
    if (!input) throw new Error("找不到终端输入框");
    const dispatch = (type: string, options: KeyboardEventInit) =>
      input.dispatchEvent(new KeyboardEvent(type, { code: "KeyE", cancelable: true, ...options }));
    dispatch("keydown", { key: "€", ctrlKey: true, altKey: true, modifierAltGraph: true });
    dispatch("keydown", { key: "€", ctrlKey: true, altKey: true, repeat: true });
    dispatch("keyup", { key: "e" });
    dispatch("keydown", { key: "€", ctrlKey: true, altKey: true });
    dispatch("keyup", { key: "e" });
    expect(
      m.rawInputs.map(({ data, key }) => [data, key?.action, key?.mods, key?.unshifted]),
    ).toEqual([
      ["€", "press", 0, 8364],
      ["€", "repeat", 0, 8364],
      ["", "release", 0, 8364],
      ["€", "press", 0, 8364],
      ["", "release", 0, 8364],
    ]);
  });

  test.each([
    { released: "Alt", keepCtrl: true },
    { released: "Ctrl", keepCtrl: false },
  ])("Ctrl+Alt 产字后先松 $released，连发保留当前语义和原按键身份", async ({ keepCtrl }) => {
    const m = await focused();
    const input = document.activeElement;
    if (!input) throw new Error("找不到终端输入框");
    const dispatch = (type: string, options: KeyboardEventInit) =>
      input.dispatchEvent(new KeyboardEvent(type, { cancelable: true, ...options }));
    dispatch("keydown", { code: "ControlLeft", key: "Control", ctrlKey: true });
    dispatch("keydown", { code: "AltLeft", key: "Alt", ctrlKey: true, altKey: true });
    dispatch("keydown", { code: "KeyE", key: "€", ctrlKey: true, altKey: true });
    const ctrl = { code: "ControlLeft", key: "Control" };
    const alt = { code: "AltLeft", key: "Alt" };
    const mods = { ctrlKey: keepCtrl, altKey: !keepCtrl };
    dispatch("keyup", { ...(keepCtrl ? alt : ctrl), ...mods });
    dispatch("keydown", { code: "KeyE", key: "e", ...mods, repeat: true });
    dispatch("keyup", keepCtrl ? ctrl : alt);
    dispatch("keyup", { code: "KeyE", key: "e" });
    const optionText = !keepCtrl && navigator.platform.startsWith("Mac");
    expect(m.rawInputs.map(({ data, key }) => [data, key])).toEqual([
      ["€", { action: "press", code: "KeyE", mods: 0, text: "€", unshifted: 8364 }],
      [
        optionText ? "e" : "",
        {
          action: "repeat",
          code: "KeyE",
          mods: keepCtrl ? 2 : optionText ? 0 : 4,
          text: "e",
          unshifted: 8364,
        },
      ],
      ["", { action: "release", code: "KeyE", mods: 0, unshifted: 8364 }],
    ]);
    expect(await m.encodeKeys()).toEqual(["€", keepCtrl ? "\x05" : optionText ? "e" : "\x1be", ""]);
  });

  test.each([
    { released: "E", ctrlAtRelease: true },
    { released: "Ctrl", ctrlAtRelease: false },
  ])(
    "kitty flags 11：Alt 松开后再先松 $released，E 只有一个原码点 release",
    async ({ ctrlAtRelease }) => {
      const m = await focused();
      await m.write("\x1b[=11;1u");
      const input = document.activeElement;
      if (!input) throw new Error("找不到终端输入框");
      const dispatch = (type: string, options: KeyboardEventInit) =>
        input.dispatchEvent(new KeyboardEvent(type, { cancelable: true, ...options }));
      const ctrl = { code: "ControlLeft", key: "Control" };
      const alt = { code: "AltLeft", key: "Alt" };
      const e = { code: "KeyE", key: "e" };
      dispatch("keydown", { ...ctrl, ctrlKey: true });
      dispatch("keydown", { ...alt, ctrlKey: true, altKey: true });
      dispatch("keydown", { ...e, key: "€", ctrlKey: true, altKey: true });
      dispatch("keyup", { ...alt, ctrlKey: true });
      dispatch("keydown", { ...e, ctrlKey: true, repeat: true });
      if (!ctrlAtRelease) dispatch("keyup", ctrl);
      dispatch("keyup", { ...e, ctrlKey: ctrlAtRelease });
      if (ctrlAtRelease) dispatch("keyup", ctrl);

      const keyEvents = m.rawInputs.flatMap(({ key }) => (key ? [key] : []));
      const encoded = await m.encodeKeys();
      expect(encoded.filter((_bytes, index) => keyEvents[index]?.code === "KeyE")).toEqual([
        "\x1b[8364u",
        "\x1b[8364;5:2u",
        ctrlAtRelease ? "\x1b[8364;5:3u" : "\x1b[8364;1:3u",
      ]);
    },
  );

  test("Shift+AltGr 的产字在 kitty 0、1、31 下都到达原生编码", async () => {
    const m = await focused();
    const input = document.activeElement;
    if (!input) throw new Error("找不到终端输入框");
    for (const [flags, bytes] of [
      [0, "€"],
      [1, "€"],
      [31, "\x1b[8364::101;;8364u"],
    ] as const) {
      await m.write(`\x1b[=${flags};1u`);
      m.rawInputs.length = 0;
      const key = {
        key: "€",
        code: "KeyE",
        ctrlKey: true,
        altKey: true,
        modifierAltGraph: true,
        shiftKey: true,
      };
      input.dispatchEvent(new KeyboardEvent("keydown", { ...key, cancelable: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", key));
      expect((await m.encodeKeys())[0], `kitty flags ${flags}`).toBe(bytes);
    }
  });

  test("report all 下 Shift、Ctrl 和 Alt 单按单放各经编码器编码一次", async () => {
    const m = await focused();
    const input = document.activeElement;
    if (!input) throw new Error("找不到终端输入框");
    const tap = (key: string, code: string, modifiers: KeyboardEventInit) => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { code, key, ...modifiers, cancelable: true }),
      );
      input.dispatchEvent(new KeyboardEvent("keyup", { code, key }));
    };
    tap("Shift", "ShiftLeft", { shiftKey: true });
    expect(m.rawInputs).toEqual([]);
    await m.write("\x1b[>11u");
    tap("Shift", "ShiftLeft", { shiftKey: true });
    tap("Control", "ControlLeft", { ctrlKey: true });
    tap("Alt", "AltLeft", { altKey: true });
    expect(await m.encodeKeys()).toEqual([
      "\x1b[57441;2u",
      "\x1b[57441;1:3u",
      "\x1b[57442;5u",
      "\x1b[57442;1:3u",
      "\x1b[57443;3u",
      "\x1b[57443;1:3u",
    ]);
  });

  test("失焦结束旧按键；回焦后的连发和松开不会变成新序列", async () => {
    const m = await focused();
    const input = m.host.querySelector("textarea");
    if (!input) throw new Error("找不到终端输入框");
    const send = (type: string, repeat = false) =>
      input.dispatchEvent(
        new KeyboardEvent(type, { key: "a", code: "KeyA", repeat, cancelable: true }),
      );
    send("keydown");
    m.view.blur();
    m.view.focus();
    send("keydown", true);
    send("keyup");
    send("keydown");
    send("keyup");
    expect(m.rawInputs.map(({ key }) => key?.action)).toEqual([
      "press",
      "release",
      "press",
      "release",
    ]);
  });

  test("空 code 能发送字符，但不会让不同未知键共用按下归属", async () => {
    const m = await focused();
    const input = m.host.querySelector("textarea");
    if (!input) throw new Error("找不到终端输入框");
    for (const [key, repeat] of [
      ["a", false],
      ["b", true],
    ] as const) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, cancelable: true }));
    }
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "b" }));
    expect(m.rawInputs.map(({ data, key }) => [data, key?.action, key?.code])).toEqual([
      ["a", "press", "Unidentified"],
    ]);
  });

  test("粘贴仍按文本送出", async () => {
    const m = await focused();
    m.view.paste("ls");
    expect(m.inputs).toEqual([{ kind: "paste", data: "ls" }]);
  });
});

describe("语义化鼠标", () => {
  function mouseInputs(m: Mounted) {
    return m.rawInputs.filter((input): input is TerminalInput & { kind: "mouse" } => {
      return input.kind === "mouse";
    });
  }

  test("程序开了上报：点击发按下与松开，位置是网格内像素并带格子尺寸", async () => {
    mounted = await mountForTest();
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    click(mounted, 2, 1);
    const { width, height } = mounted.view.cellSize;
    const sent = mouseInputs(mounted);
    expect(
      sent.map(({ data, mouse }) => ({ data, action: mouse?.action, button: mouse?.button })),
    ).toEqual([
      { data: "", action: "press", button: "left" },
      { data: "", action: "release", button: "left" },
    ]);
    const event = sent[0]?.mouse;
    expect(event?.cellWidth).toBeCloseTo(width);
    expect(event?.cellHeight).toBeCloseTo(height);
    expect(Math.floor((event?.x ?? -1) / width)).toBe(2);
    expect(Math.floor((event?.y ?? -1) / height)).toBe(1);
  });

  test("Ctrl 记在修饰键里；滚轮发 wheelUp / wheelDown 按下", async () => {
    mounted = await mountForTest();
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    const canvas = canvasOf(mounted);
    const point = cellPoint(mounted, 0, 0);
    mouseAt(canvas, "mousedown", point, { button: 2, ctrlKey: true });
    mouseAt(canvas, "mouseup", point, { button: 2, ctrlKey: true });
    canvas.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -mounted.view.cellSize.height,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        clientX: point.x,
        clientY: point.y,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(
      mouseInputs(mounted).map(({ mouse }) => [mouse?.action, mouse?.button, mouse?.mods]),
    ).toEqual([
      ["press", "right", 2],
      ["release", "right", 2],
      ["press", "wheelUp", 0],
    ]);
  });

  test("程序没开上报时不发鼠标输入（照常本地选区）", async () => {
    mounted = await mountForTest();
    click(mounted, 2, 1);
    expect(mouseInputs(mounted)).toEqual([]);
  });
});
