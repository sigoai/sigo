import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AspectRatio } from "./aspect-ratio.tsx";

describe("AspectRatio", () => {
  it("保持子内容可见并写出比例样式", () => {
    render(
      <AspectRatio ratio={16 / 9} data-testid="ratio">
        <span>preview</span>
      </AspectRatio>,
    );

    const root = screen.getByTestId("ratio");
    expect(root.getAttribute("data-slot")).toBe("aspect-ratio");
    expect(root.parentElement?.style.paddingBottom).toBe("56.25%");
    expect(screen.getByText("preview")).toBeInTheDocument();
  });
});
