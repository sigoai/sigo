import { afterEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { FakeScreenModel } from "./testing/fake-screen-model.ts";
import { mountForTest } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";

// Screen reader layer (SIGO-188): visually hidden DOM mirror of visible rows + incremental aria-live announcements.
// Mounts only through public APIs and reads the DOM by accessibility roles.

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

function listOf(host: HTMLElement): Element {
  const list = host.querySelector('[role="list"][aria-label="Terminal output"]');
  if (!list) throw new Error("Missing terminal output list");
  return list;
}

function rowsOf(host: HTMLElement): string[] {
  return [...listOf(host).querySelectorAll('[role="listitem"]')].map(
    (item) => item.textContent ?? "",
  );
}

function liveOf(host: HTMLElement): Element {
  const live = host.querySelector('[aria-live="polite"]');
  if (!live) throw new Error("没有播报区");
  return live;
}

/** Record each item added to the announcement region (screen readers only read newly added nodes). */
function recordAnnouncements(host: HTMLElement): string[] {
  const said: string[] = [];
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) said.push(node.textContent ?? "");
  }).observe(liveOf(host), { childList: true });
  return said;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Clear screen first and home the cursor so the prompt starts at row 0. */
const CLEAR = "\x1b[2J\x1b[H";

/** Wait for the screen reader layer to sync and queued announcements to flush (100ms throttle + 150ms quiet window, with ample margin). */
const settle = () => sleep(600);

async function mountWithPrompt(): Promise<Mounted> {
  // The prompt is pre-existing content on mount (written before mounting), not new output.
  mounted = await mountForTest({ cols: 20, rows: 5, initial: `${CLEAR}$ ` });
  await expect.poll(() => rowsOf(mounted!.host)[0]).toBe("$");
  return mounted;
}

describe("可见行镜像", () => {
  test("每个可见行是一项，去掉行尾空白", async () => {
    mounted = await mountForTest({ cols: 20, rows: 5 });
    await mounted.write(`${CLEAR}hello  \r\nworld`);
    await expect.poll(() => rowsOf(mounted!.host)).toEqual(["hello", "world", "", "", ""]);
  });

  test("镜像视觉隐藏、不可聚焦，不改变 Tab 顺序", async () => {
    mounted = await mountForTest();
    const list = listOf(mounted.host);
    const box = list.getBoundingClientRect();
    expect(box.width).toBeLessThanOrEqual(1);
    expect(box.height).toBeLessThanOrEqual(1);
    const layer = list.parentElement;
    expect(layer?.querySelectorAll("[tabindex], a, button, input, textarea")).toHaveLength(0);
  });

  test("写入当帧不碰镜像，节流后才跟上（不进渲染热路径）", async () => {
    const m = await mountWithPrompt();
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(listOf(m.host), { subtree: true, childList: true, characterData: true });
    // In the same task where the frame arrives (mirror apply + refresh at write end), the mirror DOM does not mutate; it updates only when the throttle fires.
    await m.write("ls");
    expect([...changes, ...observer.takeRecords()]).toHaveLength(0);
    await expect.poll(() => rowsOf(m.host)[0]).toBe("$ ls");
    observer.disconnect();
  });

  test("回看历史时镜像跟着视口，滚动不算新输出", async () => {
    const m = await mountWithPrompt();
    await m.write(Array.from({ length: 12 }, (_, i) => `\r\nline ${i}`).join(""));
    await settle();
    const said = recordAnnouncements(m.host);
    m.view.scrollTo(3);
    await expect
      .poll(() => rowsOf(m.host))
      .toEqual(["line 4", "line 5", "line 6", "line 7", "line 8"]);
    await settle();
    expect(said).toEqual([]);
  });

  test("外部屏幕镜像 refresh 后镜像跟上", async () => {
    const model = new FakeScreenModel();
    mounted = await mountForTest({ model: model });
    await expect.poll(() => rowsOf(mounted!.host)[0]).toBe("R");
    model.text = ["R", "RR", "", "", ""];
    model.markDirty();
    mounted.view.refresh();
    await expect.poll(() => rowsOf(mounted!.host)[1]).toBe("RR");
  });
});

describe("新输出播报", () => {
  test("挂载时的已有内容不播报，之后的新输出逐行播报", async () => {
    const m = await mountWithPrompt();
    const said = recordAnnouncements(m.host);
    await settle();
    expect(said).toEqual([]);
    await m.write("\r\nfoo bar\r\nbaz");
    await expect.poll(() => said).toEqual(["foo bar\nbaz"]);
  });

  test("同一行续写只播报续上的部分", async () => {
    const m = await mountWithPrompt();
    const said = recordAnnouncements(m.host);
    await m.write("\r\nBuilding");
    await expect.poll(() => said).toEqual(["Building"]);
    await m.write("... done");
    await expect.poll(() => said).toEqual(["Building", "... done"]);
  });

  test("用户打的字回显出来不再播报，回车后的输出照常播报", async () => {
    const m = await mountWithPrompt();
    const said = recordAnnouncements(m.host);
    // Typing echo memory has a 2s TTL (measured via performance.now). Under load, keystrokes alone can exceed 2s;
    // freeze performance.now so echo detection depends only on ordering rather than wall clock, while timers stay real.
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      m.view.focus();
      await userEvent.keyboard("ls");
      expect(m.inputs.map((input) => input.data).join("")).toBe("ls");
      await m.write("ls");
      await settle();
      expect(said).toEqual([]);
      await m.write("\r\nREADME.md");
      await expect.poll(() => said).toEqual(["README.md"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("刷屏合并成一条摘要：行数加最后一行", async () => {
    const m = await mountWithPrompt();
    const said = recordAnnouncements(m.host);
    await m.write(Array.from({ length: 200 }, (_, i) => `\r\nline ${i}`).join(""));
    await settle();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^\d+ new lines of output, last line: line 199$/u);
  });

  test("持续输出时节流：一秒多的连续输出只播报一两次", async () => {
    const m = await mountWithPrompt();
    const said = recordAnnouncements(m.host);
    await m.play(
      Array.from({ length: 60 }, (_, i) => `\r\ntick ${i}`),
      25,
    );
    await settle();
    expect(said.length).toBeGreaterThanOrEqual(1);
    expect(said.length).toBeLessThanOrEqual(3);
    expect(said.at(-1)).toContain("tick 59");
  });

  test("隐藏的窗格不播报；显示后镜像是最新内容，也不补报", async () => {
    const m = await mountWithPrompt();
    const said = recordAnnouncements(m.host);
    m.view.setVisible(false);
    await m.write("\r\nwhile hidden");
    await settle();
    m.view.setVisible(true);
    await expect.poll(() => rowsOf(m.host)[1]).toBe("while hidden");
    await settle();
    expect(said).toEqual([]);
  });

  test("校尺后的完整快照与首键输出落在同一轮节流时，静默重排并播报首键结果", async () => {
    const model = new FakeScreenModel();
    mounted = await mountForTest({ model: model });
    await expect.poll(() => rowsOf(mounted!.host)[0]).toBe("R");
    const said = recordAnnouncements(mounted.host);
    mounted.view.resize(18, 4);
    model.text = ["重排后已有的行", "KEYS[]", "", ""];
    mounted.view.refresh("snapshot");
    model.text[1] = "KEYS[61]";
    mounted.view.refresh();
    await expect.poll(() => rowsOf(mounted!.host)[1]).toBe("KEYS[61]");
    await expect.poll(() => said).toEqual(["KEYS[61]"]);
  });

  test("恢复暂停的观察订阅，快照中的后台文字不播报，接下来的输出仍播报", async () => {
    const model = new FakeScreenModel();
    mounted = await mountForTest({ model: model });
    const said = recordAnnouncements(mounted.host);
    mounted.view.setVisible(false);
    model.text[0] = "后台输出";
    mounted.view.refresh("snapshot");
    mounted.view.setVisible(true);
    model.text[0] = "恢复时已有的行";
    mounted.view.refresh("snapshot");
    model.text[1] = "新的输出";
    mounted.view.refresh();
    await expect.poll(() => said).toEqual(["新的输出"]);
  });

  test("改尺寸后整屏重排不当作新输出", async () => {
    const m = await mountWithPrompt();
    await m.write("\r\nabc");
    await settle();
    const said = recordAnnouncements(m.host);
    m.view.resize(30, 6);
    await expect.poll(() => rowsOf(m.host)).toHaveLength(6);
    await settle();
    expect(said).toEqual([]);
  });
});
