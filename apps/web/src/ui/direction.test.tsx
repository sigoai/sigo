import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { DirectionProvider, useDirection } from "./direction.tsx";

function DirectionProbe() {
  const direction = useDirection();
  return <span>{direction}</span>;
}

describe("DirectionProvider", () => {
  test("向子组件提供 dir", () => {
    render(
      <DirectionProvider dir="rtl">
        <DirectionProbe />
      </DirectionProvider>,
    );

    expect(screen.getByText("rtl")).toBeInTheDocument();
  });

  test("direction 别名覆盖 dir", () => {
    render(
      <DirectionProvider dir="ltr" direction="rtl">
        <DirectionProbe />
      </DirectionProvider>,
    );

    expect(screen.getByText("rtl")).toBeInTheDocument();
  });
});
