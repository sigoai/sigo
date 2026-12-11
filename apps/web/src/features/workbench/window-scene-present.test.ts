import { describe, expect, it, vi } from "vitest";

import { pendingChoice } from "./pending-choice.ts";
import { WindowSceneHandoff, type WindowWorkbenchTarget } from "./window-scene.ts";

// ADR-0028: all terminals stay mounted, so opening a workbench target presents it in place and updates the URL afterward.
// Unmounted workbench areas (another computer or a newly appeared core) stay in "opening" until offer retries; waiting on a remote first screen is the only wait.

const target = (spaceId: string, tabId?: string, coreId = "core"): WindowWorkbenchTarget => ({
  kind: "workbench",
  environmentId: "env",
  coreId,
  spaceId,
  ...(tabId && { tabId }),
});

describe("窗口意图的就地呈现", () => {
  it("目标工作区就地呈现时同步切好选择，不进入准备，地址等画面上屏后才写", async () => {
    const scene = new WindowSceneHandoff();
    const navigated: WindowWorkbenchTarget[] = [];
    scene.selection.register("env", "core", (wanted) => {
      const { environmentId, coreId, spaceId } = wanted;
      scene.selection.choose({ environmentId, coreId, spaceId, tabId: "t2" });
      return { ...wanted, tabId: "t2" };
    });
    const opened = scene.open({
      resolve: () => target("s2"),
      navigate: async (shown) => {
        navigated.push(shown as WindowWorkbenchTarget);
      },
    });
    expect(scene.snapshot().phase).toBe("idle");
    expect(navigated).toEqual([]);
    expect(scene.selection.choice()).toEqual({
      environmentId: "env",
      coreId: "core",
      spaceId: "s2",
      tabId: "t2",
    });
    expect(await opened).toBe(true);
    expect(scene.displayed()).toEqual(target("s2", "t2"));
    await vi.waitFor(() => expect(navigated).toEqual([target("s2", "t2")]));
  });

  it("目标工作区还没挂上时留在准备，挂上后 offer 再试，取消上一次", async () => {
    const scene = new WindowSceneHandoff();
    const opened = scene.open({
      resolve: () => target("s1", undefined, "other"),
      navigate: async () => {},
    });
    expect(scene.snapshot().phase).toBe("opening");
    expect(scene.blocksInput()).toBe(true);
    // Mounting a different core does not satisfy the target.
    scene.selection.register("env", "core", (wanted) => wanted);
    scene.offer("env", "core");
    expect(scene.snapshot().phase).toBe("opening");
    scene.selection.register("env", "other", (wanted) => wanted);
    scene.offer("env", "other");
    expect(scene.snapshot().phase).toBe("idle");
    expect(await opened).toBe(true);
    expect(scene.displayed()).toEqual(target("s1", undefined, "other"));
  });

  it("远程第一屏没到时等着，offer 不再重开；新意图取消它", async () => {
    const scene = new WindowSceneHandoff();
    const presenter = vi.fn((): "waiting" => "waiting");
    scene.selection.register("env", "core", presenter);
    const slow = scene.open({ resolve: () => target("s1"), navigate: async () => {} });
    expect(scene.snapshot().phase).toBe("opening");
    expect(scene.snapshot().request?.waiting).toBe(true);
    scene.offer("env", "core");
    expect(presenter).toHaveBeenCalledOnce();
    const aborted = scene.snapshot().request!.signal;
    void scene.open({ resolve: () => target("s3"), navigate: async () => {} });
    expect(aborted.aborted).toBe(true);
    await expect(slow).resolves.toBe(false);
  });

  it("本机重画等待时不挡输入、不动地址；工作区拒绝时失败并还原地址", () => {
    const scene = new WindowSceneHandoff();
    const navigate = vi.fn(async () => {});
    let result: "holding" | { failure: string } = "holding";
    scene.selection.register("env", "core", () => result);
    void scene.open({ resolve: () => target("s1"), choice: target("s1"), navigate });
    // Keep entry selection unchanged during redraw hold (<= 150 ms) so sidebar and main area switch in the same frame after redraw (SIGO-299, ADR-0028).
    expect(scene.snapshot().phase).toBe("holding");
    expect(pendingChoice(scene.snapshot())).toBeUndefined();
    expect(scene.blocksInput()).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    result = { failure: "这个 Space 已经不在了。" };
    const restoreAddress = vi.fn();
    void scene.open({ resolve: () => target("gone"), navigate, restoreAddress });
    expect(scene.snapshot()).toMatchObject({ phase: "failed", error: "这个 Space 已经不在了。" });
    expect(restoreAddress).toHaveBeenCalledOnce();
  });

  it("注销正被选中的工作区时清掉选择", () => {
    const scene = new WindowSceneHandoff();
    const stop = scene.selection.register("env", "core", (wanted) => wanted);
    scene.selection.choose({ environmentId: "env", coreId: "core", spaceId: "s", tabId: "t" });
    stop();
    expect(scene.selection.choice()).toBeUndefined();
  });
});

describe("打开失败后的焦点", () => {
  function scene() {
    document.body.innerHTML = `
      <button id="entry">beta-agent</button>
      <button id="elsewhere">设置</button>
      <div class="window-scene-slot" data-scene-role="active">
        <div data-focused="true"><div class="terminal-viewport" tabindex="-1"><textarea aria-label="终端输入"></textarea></div></div>
      </div>`;
    const handoff = new WindowSceneHandoff(undefined, () => document.body);
    handoff.selection.register("env", "core", () => ({ failure: "已失去目标电脑的访问权限。" }));
    return handoff;
  }
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  it("当场失败（目标已断线、已撤权）时焦点回到原场景的终端输入", async () => {
    const handoff = scene();
    document.querySelector<HTMLElement>("#entry")!.focus();
    void handoff.open({ resolve: () => target("s1"), navigate: async () => {} });
    expect(handoff.snapshot().phase).toBe("failed");
    await frame();
    expect(document.activeElement).toBe(document.querySelector("textarea"));
  });

  it("失败前用户已把焦点挪到别处时不抢", async () => {
    const handoff = scene();
    document.querySelector<HTMLElement>("#entry")!.focus();
    void handoff.open({ resolve: () => target("s1"), navigate: async () => {} });
    document.querySelector<HTMLElement>("#elsewhere")!.focus();
    await frame();
    expect(document.activeElement).toBe(document.querySelector("#elsewhere"));
  });
});
