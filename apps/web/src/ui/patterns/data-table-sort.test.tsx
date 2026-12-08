import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DataTableSortButton, dataTableAriaSort } from "./data-table.tsx";

describe("DataTableSortButton", () => {
  it("aria-sort 只标当前排序列", () => {
    expect(dataTableAriaSort({ key: "name", direction: "asc" }, "name")).toBe("ascending");
    expect(dataTableAriaSort({ key: "name", direction: "desc" }, "name")).toBe("descending");
    expect(dataTableAriaSort({ key: "name", direction: "asc" }, "address")).toBe("none");
  });

  it("按钮类型恒为 button，并标出排序方向", () => {
    render(<DataTableSortButton direction="desc">Terminal</DataTableSortButton>);
    const button = screen.getByRole("button", { name: /Terminal/ });
    expect(button).toHaveAttribute("type", "button");
    expect(button.querySelector("[data-sort-direction]")).toHaveAttribute(
      "data-sort-direction",
      "desc",
    );
  });
});
