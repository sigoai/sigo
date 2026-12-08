import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DataTable, type DataTableColumn } from "./data-table.tsx";

interface Terminal {
  name: string;
  address: string;
}

const COLUMNS: DataTableColumn<Terminal>[] = [
  { id: "name", header: "Terminal", cell: (t) => t.name },
  { id: "address", header: "Address", numeric: true, cell: (t) => t.address },
];
const ROWS: Terminal[] = [
  { name: "shell", address: "t7" },
  { name: "build", address: "t8" },
];

describe("DataTable", () => {
  it("按列渲染表头与行，行按 data 顺序", () => {
    render(
      <DataTable aria-label="Terminals" columns={COLUMNS} data={ROWS} getRowKey={(t) => t.name} />,
    );

    const table = screen.getByRole("table", { name: "Terminals" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Terminal", "Address"]);
    const bodyRows = within(table).getAllByRole("row").slice(1);
    expect(
      bodyRows.map((r) =>
        within(r)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ["shell", "t7"],
      ["build", "t8"],
    ]);
  });

  it("数字列表头与单元格右对齐、等宽数字；文字列不受影响", () => {
    render(
      <DataTable aria-label="Terminals" columns={COLUMNS} data={ROWS} getRowKey={(t) => t.name} />,
    );

    const priceHeader = screen.getByRole("columnheader", { name: "Address" });
    const priceCell = screen.getByRole("cell", { name: "t7" });
    for (const el of [priceHeader, priceCell]) {
      expect(el.className).toContain("text-right");
    }
    expect(priceCell.className).toContain("font-mono");
    expect(screen.getByRole("cell", { name: "shell" }).className).not.toContain("text-right");
  });

  it("dense 档行高走 --row-dense，缺省走 --row", () => {
    const { rerender } = render(
      <DataTable aria-label="Terminals" columns={COLUMNS} data={ROWS} getRowKey={(t) => t.name} />,
    );
    expect(screen.getAllByRole("row")[1]!.className).toContain("h-row");
    expect(screen.getAllByRole("row")[1]!.className).not.toContain("h-row-dense");

    rerender(
      <DataTable
        aria-label="Terminals"
        density="dense"
        columns={COLUMNS}
        data={ROWS}
        getRowKey={(t) => t.name}
      />,
    );
    expect(screen.getAllByRole("row")[1]!.className).toContain("h-row-dense");
  });

  it("无数据时空状态占满整行", () => {
    render(
      <DataTable
        aria-label="Terminals"
        columns={COLUMNS}
        data={[]}
        getRowKey={(t) => t.name}
        emptyState={<span>No terminals</span>}
      />,
    );

    const cell = screen.getByRole("cell", { name: "No terminals" });
    expect(cell.getAttribute("colspan")).toBe("2");
  });

  it("强制 card 布局时每行是一个 dl，标签来自列头", () => {
    const { container } = render(
      <DataTable
        aria-label="Terminals"
        layout="card"
        columns={COLUMNS}
        data={ROWS}
        getRowKey={(t) => t.name}
      />,
    );

    expect(container.querySelectorAll("dl")).toHaveLength(2);
    expect(screen.queryByRole("table", { name: "Terminals" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Address")).toHaveLength(2);
  });
});
