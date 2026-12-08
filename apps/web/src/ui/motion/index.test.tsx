import { render, screen, waitFor } from "@testing-library/react";
import { MotionConfigContext } from "motion/react";
import { useContext, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { animate, AnimatePresence, m, MotionProvider, presence, transitions } from "./index.ts";

function ConfigProbe() {
  const config = useContext(MotionConfigContext);
  return (
    <output
      data-testid="config"
      data-reduced-motion={config.reducedMotion}
      data-skip={String(Boolean(config.skipAnimations))}
      data-duration={String(config.transition?.duration)}
    />
  );
}

function Banner({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence>
      {open && (
        <m.div key="banner" role="status" {...presence.rise}>
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}

describe("MotionProvider", () => {
  it("跟随系统减少动态效果，默认过渡取 base 档（200ms）", () => {
    render(
      <MotionProvider>
        <ConfigProbe />
      </MotionProvider>,
    );

    const probe = screen.getByTestId("config");
    expect(probe.dataset.reducedMotion).toBe("user");
    expect(probe.dataset.skip).toBe("false");
    expect(probe.dataset.duration).toBe("0.2");
  });

  it("测试可经 skipAnimations 跳过动画", () => {
    render(
      <MotionProvider skipAnimations>
        <ConfigProbe />
      </MotionProvider>,
    );

    expect(screen.getByTestId("config").dataset.skip).toBe("true");
  });

  it("m 组件在 LazyMotion strict 下渲染，离场后节点卸载", async () => {
    const { rerender } = render(
      <MotionProvider skipAnimations>
        <Banner open>已复制</Banner>
      </MotionProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("已复制");

    rerender(
      <MotionProvider skipAnimations>
        <Banner open={false}>已复制</Banner>
      </MotionProvider>,
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("m.Reorder 来自兼容 LazyMotion 的入口", () => {
    expect(m.Reorder.Group).toBeDefined();
    expect(m.Reorder.Item).toBeDefined();
    expect(transitions.spring.type).toBe("spring");
  });

  it("re-exports standalone animate from the single motion entrypoint", () => {
    expect(typeof animate).toBe("function");
  });
});
