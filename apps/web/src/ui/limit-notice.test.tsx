import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { LimitNotice } from "./limit-notice.tsx";

describe("LimitNotice", () => {
  test("renders Free workspaces limit copy and triggers Compare plans and Upgrade actions", async () => {
    const user = userEvent.setup();
    const onComparePlans = vi.fn();
    const onUpgrade = vi.fn();
    render(<LimitNotice kind="workspaces" onComparePlans={onComparePlans} onUpgrade={onUpgrade} />);

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("You own 1 of 1 Workspaces");
    expect(status).toHaveTextContent(
      "Free includes one Workspace you own. Delete one you’re done with, or upgrade for unlimited Workspaces.",
    );

    await user.click(screen.getByRole("button", { name: "Compare plans" }));
    await user.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    expect(onComparePlans).toHaveBeenCalledTimes(1);
    expect(onUpgrade).toHaveBeenCalledTimes(1);
  });

  test("renders Free join limit copy noting Guests are always free", () => {
    render(<LimitNotice kind="join" compareHref="#plans" upgradeHref="#upgrade" />);

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("You’ve joined 1 of 1 Workspaces");
    expect(status).toHaveTextContent(
      "On Free, you can join one other Workspace as a Member. Upgrade to join more. Joining as a Guest is always free.",
    );
    expect(screen.getByRole("link", { name: "Compare plans" })).toHaveAttribute("href", "#plans");
    expect(screen.getByRole("link", { name: "Upgrade to Pro" })).toHaveAttribute(
      "href",
      "#upgrade",
    );
  });

  test("renders guests info variant with no upgrade actions and tasksMember with Ask button", async () => {
    const user = userEvent.setup();
    const onAsk = vi.fn();
    const { rerender } = render(<LimitNotice kind="guests" />);

    expect(screen.getByRole("status")).toHaveTextContent("Guests are free");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();

    rerender(<LimitNotice kind="tasksMember" askLabel="Ask Mei" onAsk={onAsk} />);
    await user.click(screen.getByRole("button", { name: "Ask Mei" }));
    expect(onAsk).toHaveBeenCalledTimes(1);
  });
});
