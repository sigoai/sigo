import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { StatusDot, StatusLabel, statusTone } from "./status-badge.tsx";

const CASES = [
  ["attention", "text-status-attention", "Needs you"],
  ["active", "text-status-active", "In progress"],
  ["done", "text-status-done", "Done"],
  ["idle", "text-status-idle", "Idle"],
] as const;

describe("StatusBadge", () => {
  test.each(CASES)("%s uses %s", (status, tone, label) => {
    expect(statusTone(status)).toBe(tone);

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
});
