import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  SettingsChoiceCard,
  SettingsChoiceGroup,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "./settings.tsx";

describe("Settings patterns", () => {
  it("draws an open list inside SettingsPage and the inset card everywhere else (decision 0164)", () => {
    const rows = (
      <SettingsSection title="General">
        <SettingsGroup data-testid="group">
          <SettingsRow label="First" />
          <SettingsRow label="Second" />
        </SettingsGroup>
      </SettingsSection>
    );
    const { rerender } = render(<SettingsPage>{rows}</SettingsPage>);
    const open = screen.getByTestId("group");
    expect(open).not.toHaveClass("bg-surface-group");
    expect(screen.getByText("Second").closest("[data-slot=settings-row]")).toHaveClass(
      "min-h-13",
      "border-t-[0.5px]",
    );
    expect(screen.getByRole("heading", { name: "General" })).toHaveClass("text-body-lg");

    rerender(rows);
    expect(screen.getByTestId("group")).toHaveClass("bg-surface-group", "rounded-card");
    expect(screen.getByText("Second").closest("[data-slot=settings-row]")).toHaveClass(
      "min-h-row-comfy",
    );
  });

  it("renders a section as a named region containing its group and rows", () => {
    render(
      <SettingsSection title="Connection" description="Applies to this browser.">
        <SettingsGroup>
          <SettingsRow label="Auto reconnect" description="Retried on focus.">
            <span>On</span>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>,
    );

    const region = screen.getByRole("region", { name: "Connection" });
    expect(screen.getByRole("heading", { level: 2, name: "Connection" })).toBeInTheDocument();
    expect(region.contains(screen.getByText("Auto reconnect"))).toBe(true);
    expect(region.contains(screen.getByText("On"))).toBe(true);
  });

  it("honors an explicit aria-label on SettingsSection instead of overriding with aria-labelledby", () => {
    render(
      <SettingsSection title="Test shortcut" aria-label="Shortcut diagnostics">
        <SettingsGroup>
          <span>ready</span>
        </SettingsGroup>
      </SettingsSection>,
    );

    const region = screen.getByRole("region", { name: "Shortcut diagnostics" });
    expect(region).not.toHaveAttribute("aria-labelledby");
    expect(screen.getByRole("heading", { level: 2, name: "Test shortcut" })).toBeInTheDocument();
  });

  it("renders leading content before the row label", () => {
    render(<SettingsRow label="Local core" leading={<span>mark</span>} />);
    expect(screen.getByText("mark")).toBeInTheDocument();
    expect(screen.getByText("Local core")).toBeInTheDocument();
  });

  it("supports stacked layout for full-width control rows inside SettingsGroup", () => {
    render(
      <SettingsGroup>
        <SettingsRow label="Color scheme" layout="stacked">
          <div role="radiogroup" aria-label="Color scheme">
            scheme options
          </div>
        </SettingsRow>
      </SettingsGroup>,
    );

    const row = screen.getByText("Color scheme").closest('[data-slot="settings-row"]');
    expect(row).toHaveAttribute("data-layout", "stacked");
    expect(screen.getByRole("radiogroup", { name: "Color scheme" })).toBeInTheDocument();
  });

  it("associates htmlFor label and aria-describedby description with a single control", () => {
    render(
      <SettingsGroup>
        <SettingsRow label="Confirm input" description="Show a summary first." htmlFor="confirm">
          <input id="confirm" type="checkbox" />
        </SettingsRow>
      </SettingsGroup>,
    );

    const control = screen.getByLabelText("Confirm input");
    expect(control.id).toBe("confirm");
    const describedBy = control.getAttribute("aria-describedby");
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
      "Show a summary first.",
    );
  });

  it("renders multiple children without throwing when htmlFor is provided", () => {
    render(
      <SettingsGroup>
        <SettingsRow label="Layout" description="Applied to new panes." htmlFor="layout">
          {false}
          <span>wide</span>
          <span>edit</span>
        </SettingsRow>
      </SettingsGroup>,
    );

    expect(screen.getByText("wide")).toBeInTheDocument();
    expect(screen.getByText("edit")).toBeInTheDocument();
  });

  it("does not attach aria-describedby to a Fragment child when htmlFor is provided", () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => errors.push(args));
    render(
      <SettingsGroup>
        <SettingsRow label="Layout" description="Applied to new panes." htmlFor="layout">
          <>
            <span>wide</span>
          </>
        </SettingsRow>
      </SettingsGroup>,
    );
    spy.mockRestore();

    expect(screen.getByText("wide")).toBeInTheDocument();
    expect(errors).toEqual([]);
  });

  it("renders choice cards with hairline ring unchecked and crisp accent ring checked", () => {
    render(
      <SettingsChoiceGroup aria-label="Theme" defaultValue="system">
        <SettingsChoiceCard value="system">Follow system</SettingsChoiceCard>
        <SettingsChoiceCard value="dark">Dark</SettingsChoiceCard>
      </SettingsChoiceGroup>,
    );
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    const on = screen.getByRole("radio", { name: "Follow system" });
    const off = screen.getByRole("radio", { name: "Dark" });
    expect(on).toHaveAttribute("aria-checked", "true");
    expect(off).toHaveAttribute("aria-checked", "false");
    for (const card of [on, off])
      expect(card).toHaveClass(
        "ring-[0.5px]",
        "ring-line-hair",
        "aria-checked:ring-2",
        "aria-checked:ring-accent",
      );
  });

  it("moves focus across choice cards with arrow keys and lands Tab on the checked card", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <SettingsChoiceGroup aria-label="Theme" defaultValue="system" onValueChange={onValueChange}>
        <SettingsChoiceCard value="system">Follow system</SettingsChoiceCard>
        <SettingsChoiceCard value="dark">Dark</SettingsChoiceCard>
        <SettingsChoiceCard value="light">Light</SettingsChoiceCard>
      </SettingsChoiceGroup>,
    );
    await user.tab();
    expect(screen.getByRole("radio", { name: "Follow system" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute("tabindex", "-1");

    // In browsers arrow keys move focus and select; in jsdom they only move focus, so confirm with Space (same as radio-group.test).
    await user.keyboard("{ArrowRight}");
    const dark = screen.getByRole("radio", { name: "Dark" });
    expect(dark).toHaveFocus();
    await user.keyboard(" ");
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(onValueChange).toHaveBeenLastCalledWith("dark");
  });

  it("keeps focus outline separate from checked ring so both remain visible together", async () => {
    const user = userEvent.setup();
    render(
      <SettingsChoiceGroup aria-label="Theme" defaultValue="system">
        <SettingsChoiceCard value="system">Follow system</SettingsChoiceCard>
      </SettingsChoiceGroup>,
    );
    await user.tab();
    const card = screen.getByRole("radio", { name: "Follow system" });
    expect(card).toHaveFocus();
    expect(card).toHaveAttribute("aria-checked", "true");
    expect(card).toHaveClass(
      "focus-visible:outline-2",
      "focus-visible:outline-line-focus/50",
      "aria-checked:ring-2",
      "aria-checked:ring-accent",
    );
    const classes = [...card.classList];
    expect(classes.filter((name) => name.startsWith("focus-visible:ring"))).toEqual([]);
    expect(classes.filter((name) => name.startsWith("aria-checked:outline"))).toEqual([]);
  });
});
