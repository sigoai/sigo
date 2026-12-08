import { CAPSULE_RADIUS } from "@sigo/design-tokens";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MotionProvider, SlidingThumb, SlidingThumbGroup } from "./index.ts";

function TabsSample({ active }: { active: "a" | "b" }) {
  return (
    <MotionProvider skipAnimations>
      <SlidingThumbGroup>
        <div role="tablist">
          <button type="button" role="tab" aria-selected={active === "a"}>
            {active === "a" && <SlidingThumb />}
            <span>Alpha</span>
          </button>
          <button type="button" role="tab" aria-selected={active === "b"}>
            {active === "b" && <SlidingThumb />}
            <span>Beta</span>
          </button>
        </div>
      </SlidingThumbGroup>
    </MotionProvider>
  );
}

describe("SlidingThumb", () => {
  it("renders a flat capsule thumb on the active item and moves when selection changes", () => {
    const { rerender } = render(<TabsSample active="a" />);
    const alpha = screen.getByRole("tab", { name: "Alpha" });
    const beta = screen.getByRole("tab", { name: "Beta" });

    const initialThumb = alpha.querySelector<HTMLElement>('[data-slot="segment-thumb"]');
    expect(initialThumb).not.toBeNull();
    expect(initialThumb).toHaveAttribute("aria-hidden", "true");
    expect(initialThumb).toHaveClass("bg-fill-segment-on", "rounded-capsule");
    expect(initialThumb?.style.borderRadius).toBe(CAPSULE_RADIUS);
    expect(beta.querySelector('[data-slot="segment-thumb"]')).toBeNull();

    rerender(<TabsSample active="b" />);
    expect(alpha.querySelector('[data-slot="segment-thumb"]')).toBeNull();
    expect(beta.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
  });

  it("throws when rendered outside a SlidingThumbGroup", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() =>
        render(
          <MotionProvider skipAnimations>
            <SlidingThumb />
          </MotionProvider>,
        ),
      ).toThrow(/SlidingThumbGroup/);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
