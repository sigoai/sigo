import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Panel } from "./panel.tsx";

describe("Panel", () => {
  it("有标题时成为以标题为名的 region，动作在标题栏里", () => {
    render(
      <Panel title="Recent terminals" actions={<button type="button">Refresh</button>}>
        <p>body</p>
      </Panel>,
    );

    const region = screen.getByRole("region", { name: "Recent terminals" });
    expect(screen.getByRole("heading", { level: 2, name: "Recent terminals" })).toBeInTheDocument();
    expect(region.contains(screen.getByRole("button", { name: "Refresh" }))).toBe(true);
    expect(region.contains(screen.getByText("body"))).toBe(true);
  });

  it("无标题时不渲染标题栏，也不冒充 region", () => {
    const { container } = render(<Panel>body</Panel>);
    expect(container.querySelector("[data-slot=panel-header]")).toBeNull();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("flush 时体内无内边距（表格 / 列表贴边）", () => {
    const { container } = render(<Panel flush>body</Panel>);
    expect(container.querySelector("[data-slot=panel-body]")?.className).not.toContain("p-panel-p");
  });
});
