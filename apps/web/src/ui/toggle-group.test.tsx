import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { ToggleGroup, ToggleGroupItem } from "./toggle-group.tsx";

describe("ToggleGroup", () => {
  test("点击项目切换单选状态", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <ToggleGroup
        type="single"
        defaultValue="list"
        aria-label="View"
        onValueChange={onValueChange}
      >
        <ToggleGroupItem value="list">List</ToggleGroupItem>
        <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
      </ToggleGroup>,
    );

    await user.click(screen.getByRole("radio", { name: "Grid" }));

    expect(onValueChange).toHaveBeenCalledWith("grid");
    expect(screen.getByRole("radio", { name: "Grid" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "List" })).not.toBeChecked();
  });

  test("禁用项不可选", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <ToggleGroup type="single" aria-label="View" onValueChange={onValueChange}>
        <ToggleGroupItem value="list" disabled>
          List
        </ToggleGroupItem>
      </ToggleGroup>,
    );

    await user.click(screen.getByRole("radio", { name: "List" }));
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
