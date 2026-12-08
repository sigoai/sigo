import { render, screen } from "@testing-library/react";
import type * as React from "react";
import { describe, expect, it } from "vitest";

import { ListRow, ListRowGroup } from "./list-row.tsx";

function Link({ children, ...props }: React.ComponentProps<"a">) {
  return <a {...props}>{children}</a>;
}

describe("ListRow", () => {
  it("asChild 时整行就是那个链接，主次文字与右侧 meta 都在里面", () => {
    render(
      <ListRowGroup>
        <ListRow asChild title="Local core" description="Listening on a Unix socket" trailing="t7">
          <Link href="/core/1" />
        </ListRow>
      </ListRowGroup>,
    );

    const link = screen.getByRole("link", { name: /Local core/ });
    expect(link.getAttribute("href")).toBe("/core/1");
    expect(link.textContent).toContain("Listening on a Unix socket");
    expect(link.textContent).toContain("t7");
  });

  it("选中行带 aria-current，未选中不带", () => {
    render(
      <ListRowGroup>
        <ListRow asChild selected title="This browser">
          <Link href="/d/1" />
        </ListRow>
        <ListRow asChild title="Other device">
          <Link href="/d/2" />
        </ListRow>
      </ListRowGroup>,
    );

    expect(screen.getByRole("link", { name: "This browser" }).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(screen.getByRole("link", { name: "Other device" }).hasAttribute("aria-current")).toBe(
      false,
    );
  });

  it("非 asChild 时保留 children 作为行内动作", () => {
    render(
      <ListRow title="Remote core" trailing={<span>offline</span>}>
        <button type="button">Remove</button>
      </ListRow>,
    );
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
    expect(screen.getByText("offline")).toBeInTheDocument();
  });
});
