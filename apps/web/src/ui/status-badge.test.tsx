import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { StatusDot, StatusLabel, statusToken, statusTone } from "./status-badge.tsx";

const CASES = [
  ["attention", "text-status-attention", "status-attention", "Needs you"],
  ["active", "text-status-active", "status-active", "In progress"],
  ["done", "text-status-done", "status-done", "Done"],
  ["idle", "text-status-idle", "status-idle", "Idle"],
] as const;

describe("StatusBadge", () => {
  test.each(CASES)("%s uses %s", (status, tone, token, label) => {
    expect(statusTone(status)).toBe(tone);
    expect(statusToken(status)).toBe(token);

    const { container } = render(
      <>
        <StatusDot status={status} />
        <StatusDot status={status} variant="dot" />
        <StatusLabel status={status} />
      </>,
    );

    const dots = container.querySelectorAll('[data-slot="status-dot"]');
    // Idle omits the default glyph indicator while retaining explicit variant="dot" for offline indicators.
    expect(dots).toHaveLength(status === "idle" ? 1 : 2);
    for (const dot of dots) {
      expect(dot).toHaveClass(tone);
      expect(dot).toHaveAttribute("aria-hidden", "true");
      expect(dot).toHaveAttribute("data-tone", status);
    }
    expect(screen.getByText(label)).toHaveClass(tone);
  });

  test("StatusLabel supports custom copy while preserving status color", () => {
    render(<StatusLabel status="attention">Waiting for reply</StatusLabel>);
    expect(screen.getByText("Waiting for reply")).toHaveClass("text-status-attention");
  });

  test("In progress glyph renders the expanding ping wave only for active status and Idle renders nothing", () => {
    const { container } = render(
      <>
        <StatusDot status="active" />
        <StatusDot status="attention" />
        <StatusDot status="done" />
        <StatusDot status="idle" />
      </>,
    );
    const pings = container.querySelectorAll('[data-slot="status-ping"]');
    expect(pings).toHaveLength(1);
    expect(pings[0]).toHaveClass("animate-status-ping", "motion-reduce:hidden");
    expect(container.querySelector('[data-tone="idle"]')).toBeNull();
  });

  test("re-entering In progress mounts a fresh ping node so the 3-pulse ripple replays", () => {
    const { container, rerender } = render(<StatusDot status="active" />);
    const first = container.querySelector('[data-slot="status-ping"]');
    expect(first).not.toBeNull();

    rerender(<StatusDot status="active" />);
    // Staying In progress keeps the settled node: no replay on unrelated re-renders.
    expect(container.querySelector('[data-slot="status-ping"]')).toBe(first);

    rerender(<StatusDot status="attention" />);
    expect(container.querySelector('[data-slot="status-ping"]')).toBeNull();

    rerender(<StatusDot status="active" />);
    const replayed = container.querySelector('[data-slot="status-ping"]');
    expect(replayed).not.toBeNull();
    expect(replayed).not.toBe(first);
  });

  test("a keyed dot remounting with an unchanged In progress status does not replay the ping", () => {
    const pingKey = "remount-terminal";
    const first = render(<StatusDot status="active" pingKey={pingKey} />);
    expect(first.container.querySelector('[data-slot="status-ping"]')).not.toBeNull();
    first.unmount();

    // A Tab revisit remounts the card: same terminal, still In progress.
    const again = render(<StatusDot status="active" pingKey={pingKey} />);
    expect(again.container.querySelector('[data-slot="status-dot"]')).not.toBeNull();
    expect(again.container.querySelector('[data-slot="status-ping"]')).toBeNull();
    again.unmount();
  });

  test("a keyed dot pings when its terminal entered In progress while it was unmounted", () => {
    const pingKey = "hidden-transition-terminal";
    render(<StatusDot status="active" pingKey={pingKey} />).unmount();
    // Another surface (Inbox row) showed the terminal leave In progress meanwhile.
    render(<StatusDot status="attention" pingKey={pingKey} />).unmount();

    const { container } = render(<StatusDot status="active" pingKey={pingKey} />);
    expect(container.querySelector('[data-slot="status-ping"]')).not.toBeNull();
  });

  test("a keyed dot still replays when its terminal re-enters In progress while mounted", () => {
    const pingKey = "mounted-transition-terminal";
    const { container, rerender } = render(<StatusDot status="active" pingKey={pingKey} />);
    expect(container.querySelector('[data-slot="status-ping"]')).not.toBeNull();
    rerender(<StatusDot status="attention" pingKey={pingKey} />);
    rerender(<StatusDot status="active" pingKey={pingKey} />);
    expect(container.querySelector('[data-slot="status-ping"]')).not.toBeNull();
  });

  test("a spinning In progress glyph shows the braille spinner instead of the ripple and keeps the pane pulse armed", () => {
    const pingKey = "spinning-terminal";
    const inbox = render(<StatusDot status="active" pingKey={pingKey} spin />);
    const spinner = inbox.container.querySelector('[data-slot="status-spinner"]');
    expect(spinner).toHaveAttribute("data-frame", "0");
    expect(spinner).toHaveClass("motion-reduce:hidden");
    expect(spinner?.querySelectorAll("circle")).toHaveLength(6);
    expect(inbox.container.querySelector('[data-slot="status-ping"]')).toBeNull();
    inbox.unmount();

    // The spinner does not mark In progress as seen, so the pane header still plays its pulses.
    const pane = render(<StatusDot status="active" pingKey={pingKey} />);
    expect(pane.container.querySelector('[data-slot="status-ping"]')).not.toBeNull();
    pane.unmount();
  });

  test("spin only changes In progress glyphs", () => {
    const { container } = render(<StatusDot status="done" spin />);
    expect(container.querySelector('[data-slot="status-spinner"]')).toBeNull();
  });
});
