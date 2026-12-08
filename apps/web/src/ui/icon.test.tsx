import { render } from "@testing-library/react";
import { Star } from "lucide-react";
import { describe, expect, it } from "vitest";

import { Icon } from "./icon.tsx";

describe("Icon", () => {
  it("接受 SVG 组件并透传 aria-label", () => {
    const { container } = render(<Icon icon={Star} aria-label="favorite" />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("aria-label")).toBe("favorite");
  });

  it("接受旧 sprite symbol 形状并渲染 use 引用", () => {
    const { container } = render(<Icon icon={{ id: "mark", viewBox: "0 0 16 16" }} />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(svg?.querySelector("use")?.getAttribute("xlink:href")).toBe("#mark");
  });
});
