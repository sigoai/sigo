import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
} from "./input-group.tsx";

describe("InputGroup", () => {
  test("组合 addon、input 与按钮并保留分组语义", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <InputGroup aria-label="Search terminals">
        <InputGroupAddon>
          <InputGroupText>⌘K</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput aria-label="Terminal search" placeholder="Find a terminal" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton onClick={onClick}>Clear</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>,
    );

    expect(screen.getByRole("group", { name: "Search terminals" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Terminal search"), "build");
    expect(screen.getByLabelText("Terminal search")).toHaveValue("build");

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("textarea 变体保留多行输入", async () => {
    const user = userEvent.setup();
    render(
      <InputGroup>
        <InputGroupTextarea aria-label="Notes" placeholder="Notes" />
      </InputGroup>,
    );

    const textarea = screen.getByLabelText("Notes");
    await user.type(textarea, "first\nsecond");
    expect(textarea).toHaveValue("first\nsecond");
  });

  test("错误态通过 aria-invalid 传给井", () => {
    const { container } = render(
      <InputGroup>
        <InputGroupInput aria-label="Value" aria-invalid />
      </InputGroup>,
    );

    expect(container.querySelector("[data-slot=input-group]")).toHaveClass(
      "has-[[data-slot][aria-invalid=true]]:border-danger",
    );
  });
});
