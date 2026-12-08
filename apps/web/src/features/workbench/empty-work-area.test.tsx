import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { EmptyWorkArea } from "./empty-work-area.tsx";

describe("EmptyWorkArea (DeskStateEmptyWork)", () => {
  test("kind=noCore renders herdr-core not found copy and wires Find again and Choose core in Settings", () => {
    const onFindAgain = vi.fn();
    const onChooseCore = vi.fn();

    render(
      <EmptyWorkArea
        kind="noCore"
        onPrimary={onFindAgain}
        onSecondary={onChooseCore}
        primaryDisabled={false}
      />,
    );

    const region = screen.getByRole("region", { name: "herdr-core not found" });
    expect(region).toHaveAttribute("data-slot", "empty-work-area");
    expect(region).toHaveAttribute("data-kind", "noCore");
    expect(within(region).getByRole("heading", { name: "herdr-core not found" })).toBeVisible();
    expect(
      within(region).getByText(
        "Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings.",
      ),
    ).toBeVisible();

    const findAgain = within(region).getByRole("button", { name: "Find again" });
    expect(findAgain).toHaveAttribute("data-variant", "accent");
    fireEvent.click(findAgain);
    expect(onFindAgain).toHaveBeenCalledTimes(1);

    const chooseCore = within(region).getByRole("button", { name: "Choose core in Settings" });
    expect(chooseCore).toHaveAttribute("data-variant", "secondary");
    fireEvent.click(chooseCore);
    expect(onChooseCore).toHaveBeenCalledTimes(1);
  });

  test("kind=noTerminals renders No terminals yet copy and wires New terminal with no secondary button", () => {
    const onNewTerminal = vi.fn();

    render(<EmptyWorkArea kind="noTerminals" onPrimary={onNewTerminal} primaryDisabled={false} />);

    const region = screen.getByRole("region", { name: "No terminals yet" });
    expect(region).toHaveAttribute("data-slot", "empty-work-area");
    expect(region).toHaveAttribute("data-kind", "noTerminals");
    expect(within(region).getByRole("heading", { name: "No terminals yet" })).toBeVisible();
    expect(
      within(region).getByText(
        "Terminals run on this computer and keep running when you close Sigo.",
      ),
    ).toBeVisible();

    const buttons = within(region).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName("New terminal");
    expect(buttons[0]).toHaveAttribute("data-variant", "accent");
    fireEvent.click(buttons[0]!);
    expect(onNewTerminal).toHaveBeenCalledTimes(1);
  });

  test("kind=noTerminals with local=false uses remote computer copy instead of claiming terminals run on this computer", () => {
    const onNewTerminal = vi.fn();

    render(
      <EmptyWorkArea
        kind="noTerminals"
        local={false}
        onPrimary={onNewTerminal}
        primaryDisabled={false}
      />,
    );

    const region = screen.getByRole("region", { name: "No terminals yet" });
    expect(
      within(region).getByText(
        "Terminals run on that computer and keep running when you close Sigo.",
      ),
    ).toBeVisible();
    expect(region).not.toHaveTextContent("on this computer");
  });

  test("disables the primary button while an action is in flight", () => {
    const onPrimary = vi.fn();

    render(<EmptyWorkArea kind="noTerminals" onPrimary={onPrimary} primaryDisabled />);

    const button = screen.getByRole("button", { name: "New terminal" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onPrimary).not.toHaveBeenCalled();
  });
});
