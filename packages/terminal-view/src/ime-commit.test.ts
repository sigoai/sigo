import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";

import { mountForTest } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import {
  cancel,
  commit,
  compose,
  dispatchKey,
  isChromium,
  resetSyntheticIme,
} from "./testing/ime.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  resetSyntheticIme();
});

async function focused(options: Parameters<typeof mountForTest>[0] = {}) {
  mounted = await mountForTest(options);
  mounted.view.focus();
  return mounted;
}

/** Key pressed during composition: Chromium dispatches real key events via CDP (browser marks isComposing during composition), WebKit synthesizes keyCode 229. */
async function keyDuringComposition(key: "Escape" | "Backspace" | "Enter") {
  if (isChromium) {
    const codes = { Escape: 27, Backspace: 8, Enter: 13 } as const;
    await cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code: key,
      windowsVirtualKeyCode: codes[key],
    });
    await cdp().send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: key,
      windowsVirtualKeyCode: codes[key],
    });
    return;
  }
  dispatchKey(key, 229, true);
}

const text = (data: string) => ({ kind: "text", data });

describe("确认的文字", () => {
  test("选字回车只发出一次确认的文字，回车本身不发出", async () => {
    const m = await focused();
    await compose("n");
    await compose("ni");
    await keyDuringComposition("Enter");
    await commit("你");
    await userEvent.keyboard("a");
    expect(m.inputs).toEqual([text("你"), { kind: "key", data: "a" }]);
  });

  test("组合中 Esc 只取消组合，不发出任何输入", async () => {
    const m = await focused();
    await compose("ni");
    await keyDuringComposition("Escape");
    await cancel();
    expect(m.inputs).toEqual([]);
  });

  test("组合中退格只删预编辑串，不发出 DEL", async () => {
    const m = await focused();
    await compose("nih");
    await keyDuringComposition("Backspace");
    await compose("ni");
    await commit("你");
    expect(m.inputs).toEqual([text("你")]);
  });

  test("快速连续多次组合：顺序与输入一致，不丢不重", async () => {
    const m = await focused();
    for (const [preedit, word] of [
      ["ni", "你"],
      ["hao", "好"],
      ["shi", "世"],
      ["jie", "界"],
    ] as const) {
      await compose(preedit);
      await commit(word);
    }
    await userEvent.keyboard("!");
    await compose("a");
    await commit("啊");
    expect(m.inputs).toEqual([
      text("你"),
      text("好"),
      text("世"),
      text("界"),
      { kind: "key", data: "!" },
      text("啊"),
    ]);
  });

  test("谚文按音节连续提交：上一音节确认后立即开始下一音节", async () => {
    const m = await focused();
    await compose("ㅎ");
    await compose("하");
    await commit("하");
    await compose("ㄴ");
    await compose("나");
    await commit("나");
    expect(m.inputs).toEqual([text("하"), text("나")]);
  });

  test("组合期间按键不触发 key 输入（接管只看确认的文字与按键字节）", async () => {
    const m = await focused();
    await compose("wo");
    await compose("wo'm");
    expect(m.inputs).toEqual([]);
  });

  test.runIf(isChromium)("不经按键到达的文本（表情面板、听写）按确认的文字发出一次", async () => {
    const m = await focused();
    await cdp().send("Input.insertText", { text: "👍" });
    expect(m.inputs).toEqual([text("👍")]);
  });

  // macOS Chinese IMEs commit punctuation without composition: keydown carries the physical key (Period / Backslash),
  // keyCode is not 229, and the inserted text is the IME's full-width substitute.
  test.runIf(isChromium)(
    "IME-substituted punctuation sends the inserted text, not the physical key",
    async () => {
      const m = await focused();
      for (const [key, code, keyCode, substitute] of [
        [".", "Period", 190, "。"],
        ["\\", "Backslash", 220, "、"],
        [",", "Comma", 188, "，"],
        ["?", "Slash", 191, "？"],
        ["^", "Digit6", 54, "……"],
        ['"', "Quote", 222, "“"],
      ] as const) {
        // Shift (CDP modifier 8) for the shifted punctuation keys.
        const modifiers = /[?^"]/.test(key) ? 8 : 0;
        const base = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
        await cdp().send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: substitute });
        await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
      }
      await userEvent.keyboard(".");
      expect(m.inputs).toEqual([
        text("。"),
        text("、"),
        text("，"),
        text("？"),
        text("……"),
        text("“"),
        { kind: "key", data: "." },
      ]);
    },
  );

  test("宿主拒收的按键，其默认插入不算终端输入", async () => {
    const m = await focused({ shouldHandleKey: (event) => event.key !== "x" });
    await userEvent.keyboard("xy");
    expect(m.inputs).toEqual([{ kind: "key", data: "y" }]);
  });
});

describe("Safari 事件顺序（合成事件）", () => {
  function target() {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) throw new Error("没有聚焦的输入元素");
    return element;
  }
  const composition = (type: string, data: string) =>
    target().dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
  const input = (inputType: string, data: string | null, isComposing: boolean) =>
    target().dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType, data, isComposing }),
    );

  function begin(preedit: string) {
    dispatchKey("Process", 229, false);
    composition("compositionstart", "");
    composition("compositionupdate", preedit);
    input("insertCompositionText", preedit, true);
  }

  test("compositionend 之后才到的回车 keydown（229，isComposing=false）不发出回车", async () => {
    const m = await focused();
    begin("ni");
    composition("compositionupdate", "你");
    input("insertCompositionText", "你", true);
    composition("compositionend", "你");
    expect(dispatchKey("Enter", 229, false)).toBe(false);
    expect(m.inputs).toEqual([text("你")]);
  });

  test("compositionend 之后补发的 insertFromComposition 不重复发出", async () => {
    const m = await focused();
    begin("ni");
    composition("compositionend", "你");
    input("deleteCompositionText", null, false);
    input("insertFromComposition", "你", false);
    dispatchKey("Enter", 229, false);
    await userEvent.keyboard("a");
    expect(m.inputs).toEqual([text("你"), { kind: "key", data: "a" }]);
  });

  test("确认前先删后插（isComposing=true）再 compositionend，只发出一次", async () => {
    const m = await focused();
    begin("ni");
    input("deleteCompositionText", null, true);
    input("insertFromComposition", "你", true);
    composition("compositionend", "你");
    dispatchKey("Enter", 229, false);
    expect(m.inputs).toEqual([text("你")]);
  });

  test("相同的字连续确认两次，各发一次", async () => {
    const m = await focused();
    begin("ni");
    composition("compositionend", "你");
    input("insertFromComposition", "你", false);
    begin("ni");
    composition("compositionend", "你");
    input("insertFromComposition", "你", false);
    expect(m.inputs).toEqual([text("你"), text("你")]);
  });

  test("隐藏窗格清除未提交日语，恢复后的旧确认也不会补交", async () => {
    const m = await focused();
    const original = target();
    begin("にほん");
    m.view.setVisible(false);
    original.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyX", key: "x", cancelable: true }),
    );
    m.view.setVisible(true);
    m.view.focus();
    await userEvent.keyboard("z");
    input("insertFromComposition", "日本", false);
    composition("compositionend", "日本");
    input("insertText", "日本", false);
    expect(m.inputs).toEqual([{ kind: "key", data: "z" }]);
    input("insertText", "新しい入力", false);
    expect(m.inputs).toEqual([{ kind: "key", data: "z" }, text("新しい入力")]);
    begin("にほん");
    composition("compositionend", "日本");
    expect(m.inputs).toEqual([{ kind: "key", data: "z" }, text("新しい入力"), text("日本")]);
  });

  test("旧 compositionend 先到时，新按键后的同文普通输入仍然有效", async () => {
    const m = await focused();
    begin("にほん");
    m.view.setVisible(false);
    m.view.setVisible(true);
    m.view.focus();
    composition("compositionend", "日本");
    await userEvent.keyboard("z");
    expect(m.inputs).toEqual([{ kind: "key", data: "z" }]);
    input("insertText", "日本", false);
    expect(m.inputs).toEqual([{ kind: "key", data: "z" }, text("日本")]);
  });
});
