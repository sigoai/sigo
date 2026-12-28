import { render } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { NestGuide, nestGuideLevels } from "./nest-guide.tsx";

describe("NestGuide", () => {
  test("nest guide lines run on only while a later row sits at that level", () => {
    // A helper, its own helper, another helper, and a last one with a child (decision 0149).
    const depths = [1, 2, 1, 1, 2];
    expect(depths.map((_, index) => nestGuideLevels(depths, index))).toEqual([
      [true],
      [true, false],
      [true],
      [false],
      [false, false],
    ]);
  });

  test("draws one elbow per nested row and a line for each level that runs on", () => {
    const { container } = render(<NestGuide continues={[true, false]} />);
    expect(container.querySelectorAll('[data-slot="nest-guide-line"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-slot="nest-guide-elbow"]')).toHaveLength(1);
  });
});
