import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Skeleton } from "./skeleton.tsx";

describe("Skeleton", () => {
  it("是纯装饰占位，不进入无障碍树", () => {
    const { container } = render(<Skeleton className="h-4 w-24" />);
    const skeleton = container.querySelector("[data-slot=skeleton]");
    expect(skeleton?.getAttribute("aria-hidden")).toBe("true");
    expect(skeleton?.className).toContain("animate-pulse");
  });
});
