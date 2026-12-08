import { expect, test, vi } from "vitest";

import { FakeScreenModel } from "./testing/fake-screen-model.ts";
import { mountForTest, nextFrame } from "./testing/fixture.ts";
import { drag } from "./testing/pointer.ts";

test("删除内层结束标记后拼出的结束标记也不会进入终端", async ({ onTestFinished }) => {
  const mounted = await mountForTest({ initial: "\x1b[?2004h" });
  onTestFinished(() => mounted.cleanup());

  expect(mounted.view.paste("甲\x1b[20\x1b[201~1~乙")).toBe("submitted");
  expect(mounted.view.paste("\x1b[20\x1b[20\x1b[201~1~1~")).toBe("unsafe-paste");
  expect(mounted.inputs).toEqual([{ kind: "paste", data: "\x1b[200~甲乙\x1b[201~" }]);
});

test("默认拖选终端文本后保留系统剪贴板中的原有内容", async ({ onTestFinished }) => {
  let clipboardText = "先前复制的内容";
  // Mock only the system clipboard boundary. Selection dragging runs through the real view without mutating the host clipboard.
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
    clipboardText = text;
    return Promise.resolve();
  });
  onTestFinished(() => {
    writeText.mockRestore();
  });

  const model = new FakeScreenModel();
  model.text[0] = "hello world";
  const mounted = await mountForTest({ model });
  onTestFinished(() => mounted.cleanup());

  await nextFrame();
  drag(mounted, [6, 0], [10, 0]);
  await nextFrame();

  expect(mounted.view.getSelection()).toBe("world");
  expect(clipboardText).toBe("先前复制的内容");
});
