import { afterEach, describe, expect, test } from "vitest";

import { FakeScreenModel } from "./testing/fake-screen-model.ts";
import { mountForTest, nextFrame, TEST_THEME } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";

// External screen model (SIGO-179): the view does not parse VT, reading terminal state only from the mirror; theme changes pass theme colors to the mirror.
// The fake mirror resolves by "palette index -> theme color", matching the real mirror's convention.

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

describe("外部屏幕镜像", () => {
  test("挂上时把视图主题色交给镜像，镜像按「调色板序号 → 主题色」解析", async () => {
    const model = new FakeScreenModel();
    mounted = await mountForTest({ model: model });
    expect(model.colors.at(-1)).toMatchObject({ foreground: 0xf0f0f0 });
    expect(model.colors.at(-1)?.palette?.[1]).toBe(0xff0000);
  });

  test("换主题只把新主题色交给镜像，渲染器拿到新调色板，镜像内容不动", async () => {
    const model = new FakeScreenModel();
    mounted = await mountForTest({ model: model });
    mounted.view.setAppearance({ theme: { ...TEST_THEME, red: "#00ff00" } });
    expect(model.colors.at(-1)?.palette?.[1]).toBe(0x00ff00);
    expect(mounted.renderer.last?.palette[1]).toBe(0x00ff00);
    expect(model.text[0]).toBe("R");
  });

  test("回看历史时镜像的历史增长（SIGO-181），refresh 后视口下移，看着的还是同一段", async () => {
    const model = new FakeScreenModel();
    model.history = 100;
    mounted = await mountForTest({ model: model });
    await nextFrame();
    mounted.view.refresh();
    mounted.view.scrollTo(30);
    model.history = 112;
    mounted.view.refresh();
    expect(mounted.view.getScroll()).toEqual({ offset: 42, scrollbackLength: 112 });
    mounted.view.scrollTo(0);
    model.history = 120;
    mounted.view.refresh();
    expect(mounted.view.getScroll().offset).toBe(0);
  });
});
