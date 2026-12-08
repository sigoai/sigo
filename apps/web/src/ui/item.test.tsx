import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "./item.tsx";

describe("Item", () => {
  it("组合成列表语义，标题、说明、动作各就位", () => {
    render(
      <ItemGroup>
        <Item variant="outline" size="sm">
          <ItemMedia variant="icon">
            <span>i</span>
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Local core</ItemTitle>
            <ItemDescription>Listening on a Unix socket.</ItemDescription>
          </ItemContent>
          <ItemActions>
            <button type="button">Open</button>
          </ItemActions>
        </Item>
        <ItemSeparator />
      </ItemGroup>,
    );

    expect(screen.getByRole("list")).toBeInTheDocument();
    expect(screen.getByText("Local core")).toBeInTheDocument();
    expect(screen.getByText("Listening on a Unix socket.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(screen.getByRole("separator")).toHaveAttribute("data-orientation", "horizontal");
  });
});
