import { afterEach, describe, expect, test } from "vitest";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { cancel, commit, compose, isChromium, resetSyntheticIme } from "./testing/ime.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  resetSyntheticIme();
});

// Preedit strings are drawn at the cursor cell by the renderer (interactive overlay, SIGO-185): here we inspect the preedit
// cells pushed by the view to the renderer, where each grapheme is [col, row, width, imeSelected].
// Pixel acceptance for rendering (glyphs, underlines, inversion) lives in @sigo/terminal-renderer's interaction.test.

/** Cursor hidden (DECTCEM): preedit string still positions at the real cursor. */
const HIDE_CURSOR = "\x1b[2J\x1b[H\x1b[?25l";

async function focused(options: Parameters<typeof mountForTest>[0] = {}) {
  mounted = await mountForTest(options);
  await mounted.write(HIDE_CURSOR);
  mounted.view.focus();
  return mounted;
}

/** Preedit cells pushed to the renderer: [col, row, width, selected]; empty when there is no preedit. */
function preedit(m: Mounted) {
  const cells = m.renderer.layer?.preedit?.cells ?? new Uint32Array(0);
  const out: [number, number, number, boolean][] = [];
  for (let index = 0; index + 2 < cells.length; index += 3) {
    const meta = cells[index + 2] ?? 0;
    out.push([cells[index] ?? 0, cells[index + 1] ?? 0, meta & 0xff, ((meta >> 8) & 1) === 1]);
  }
  return out;
}

describe("预编辑串画在光标处", () => {
  test("从光标格起排在后面的格子上，确认后消失", async () => {
    const m = await focused();
    await m.write("ab\r\n");
    await compose("ni");
    await nextFrame();
    expect(preedit(m)).toEqual([
      [0, 1, 1, false],
      [1, 1, 1, false],
    ]);
    expect(m.renderer.layer?.preedit?.text).toBe("ni");

    await commit("你");
    await nextFrame();
    expect(preedit(m)).toEqual([]);
  });

  test("宽字符按 2 格计", async () => {
    const m = await focused();
    await m.write("x");
    await compose("中文");
    await nextFrame();
    expect(preedit(m)).toEqual([
      [1, 0, 2, false],
      [3, 0, 2, false],
    ]);
  });

  test("超出行尾折到下一行行首，不产生横向滚动", async () => {
    const m = await focused();
    await m.write("x".repeat(18));
    const width = m.host.scrollWidth;
    await compose("abcd");
    await nextFrame();
    expect(preedit(m).map(([col, row]) => [col, row])).toEqual([
      [18, 0],
      [19, 0],
      [0, 1],
      [1, 1],
    ]);
    expect(m.host.scrollWidth).toBe(width);
  });

  test("宽字符放不下行尾最后一格时整个折到下一行", async () => {
    const m = await focused();
    await m.write("x".repeat(19));
    await compose("中");
    await nextFrame();
    expect(preedit(m)).toEqual([[0, 1, 2, false]]);
  });

  test("Esc 取消组合后预编辑串消失", async () => {
    const m = await focused();
    await compose("ni");
    await cancel();
    await nextFrame();
    expect(preedit(m)).toEqual([]);
  });

  test("组合期间页面与滚动容器的滚动位置不变", async () => {
    mounted = await mountForTest();
    const m = mounted;
    await m.write(HIDE_CURSOR);
    // Mount the host inside a narrow scrollable container while the page itself is also scrolled.
    const scroller = document.createElement("div");
    Object.assign(scroller.style, { width: "120px", height: "60px", overflow: "auto" });
    const spacer = document.createElement("div");
    spacer.style.height = "3000px";
    document.body.prepend(spacer);
    document.body.append(scroller);
    scroller.append(m.host);
    window.scrollTo(0, 200);
    scroller.scrollLeft = 30;
    scroller.scrollTop = 10;
    await m.write("x".repeat(15));
    m.view.focus();
    const before = { page: window.scrollY, left: scroller.scrollLeft, top: scroller.scrollTop };
    try {
      await compose("zhongwenshuru");
      await nextFrame();
      await compose("zhongwenshurufa");
      await nextFrame();
      expect({ page: window.scrollY, left: scroller.scrollLeft, top: scroller.scrollTop }).toEqual(
        before,
      );
    } finally {
      spacer.remove();
      scroller.remove();
    }
  });

  test.runIf(isChromium)("输入法选中的分节标为选中（渲染器反色画），其余不选中", async () => {
    const m = await focused();
    await compose("a b", { start: 1, end: 2 });
    await nextFrame();
    expect(preedit(m).map(([, , , selected]) => selected)).toEqual([false, true, false]);
  });
});
