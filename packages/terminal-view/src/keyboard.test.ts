import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { mountForTest } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

async function focused(options: Parameters<typeof mountForTest>[0] = {}) {
  mounted = await mountForTest(options);
  mounted.view.focus();
  return mounted;
}

// Byte encoding of keys lives in the host (SIGO-186, expectations in packages/terminal-vt/src/input.test.ts); here we test the view side:
// typed text, timestamps, focus, host interception, and paste. Semantic fields are tested in input-events.test.ts.

/** Typed characters from press events (empty string for function keys and Ctrl chords). */
function typed(mounted: Mounted) {
  return mounted.rawInputs
    .filter((input) => input.kind === "key" && input.key?.action !== "release")
    .map((input) => input.data);
}

describe("按键", () => {
  test("英文字母与 Shift 大写：data 是打出的字", async () => {
    const m = await focused();
    await userEvent.keyboard("aZ");
    expect(typed(m)).toEqual(["a", "Z"]);
  });

  test("按键输入带上 keydown 的事件时间戳，供端到端延迟追踪用作起点", async () => {
    const m = await focused();
    const stamps: number[] = [];
    const record = (event: KeyboardEvent) => stamps.push(event.timeStamp);
    document.addEventListener("keydown", record, { capture: true });
    try {
      await userEvent.keyboard("q");
    } finally {
      document.removeEventListener("keydown", record, { capture: true });
    }
    const key = m.rawInputs.find((input) => input.kind === "key");
    expect(stamps).toHaveLength(1);
    expect(key?.at).toBe(stamps[0]);
  });

  test("Tab 留在终端里，不把焦点移出", async () => {
    const m = await focused();
    await userEvent.keyboard("{Tab}");
    expect(m.view.hasFocus()).toBe(true);
  });

  test("宿主拒收的按键不发输入，事件照常冒泡给宿主", async () => {
    const m = await focused({
      shouldHandleKey: (event) => !(event.shiftKey && event.key === "Escape"),
    });
    const seen: string[] = [];
    const onKey = (event: KeyboardEvent) => seen.push(event.key);
    m.host.addEventListener("keydown", onKey);
    await userEvent.keyboard("{Shift>}{Escape}{/Shift}x");
    m.host.removeEventListener("keydown", onKey);
    expect(typed(m)).toEqual(["x"]);
    expect(seen).toContain("Escape");
    expect(seen).not.toContain("x");
  });

  test("⌘ 组合留给宿主快捷键，不送给程序", async () => {
    const m = await focused();
    await userEvent.keyboard("{Meta>}k{/Meta}");
    expect(typed(m)).toEqual([]);
  });
});

describe("粘贴", () => {
  function paste(text: string) {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    const target = document.activeElement;
    if (!target) throw new Error("没有焦点元素");
    const event = new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  }

  test("未开 bracketed paste 时原样送出", async () => {
    const m = await focused();
    const event = paste("echo hi\n");
    expect(event.defaultPrevented).toBe(true);
    expect(m.inputs).toEqual([{ kind: "paste", data: "echo hi\n" }]);
  });

  test("开启 bracketed paste（模式 2004）后加括号，并剔除内容里伪造的结束括号", async () => {
    const m = await focused();
    await m.write("\x1b[?2004h");
    paste("ls");
    paste("a\x1b[201~rm -rf b");
    expect(m.inputs).toEqual([
      { kind: "paste", data: "\x1b[200~ls\x1b[201~" },
      { kind: "paste", data: "\x1b[200~arm -rf b\x1b[201~" },
    ]);
  });

  test("公开的 paste 入口按同样规则送出", async () => {
    const m = await focused();
    await m.write("\x1b[?2004h");
    m.view.paste("x");
    expect(m.inputs).toEqual([{ kind: "paste", data: "\x1b[200~x\x1b[201~" }]);
  });
});
