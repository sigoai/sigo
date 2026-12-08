import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerDevHudSection } from "./dev-hud-registry.ts";
import { latencyTracer, startDevHud, stopDevHud } from "./dev-hud-runtime.ts";
import { DevHud } from "./dev-hud.tsx";

afterEach(() => {
  stopDevHud();
  localStorage.clear();
  vi.useRealTimers();
});

describe("Dev HUD", () => {
  it("does not render or allocate trace IDs when disabled", () => {
    startDevHud();
    render(<DevHud />);
    expect(screen.queryByRole("complementary", { name: "Dev HUD" })).toBeNull();
    expect(latencyTracer().begin({}, 0)).toBeUndefined();
  });

  it("enables only when switch value is 1", () => {
    localStorage.setItem("sigo:dev-hud", "true");
    startDevHud();
    expect(latencyTracer().enabled).toBe(false);
  });

  it("shows per-hop key latency distribution and respects section order and unregister", async () => {
    vi.useFakeTimers();
    localStorage.setItem("sigo:dev-hud", "1");
    startDevHud();
    const pane = {};
    const tracer = latencyTracer();
    const trace = tracer.begin(pane, 100);
    tracer.mark(trace, "send", 101.5);
    tracer.settleCore(trace, 103);
    tracer.painted(tracer.echo(pane, 108), 116);

    render(<DevHud />);
    const unregister = registerDevHudSection({
      id: "host",
      title: "Host",
      order: 0,
      rows: () => [{ label: "Version", value: "0.1.0 · ghostty abc123" }],
    });
    await act(() => vi.advanceTimersByTimeAsync(300));

    const panel = screen.getByRole("complementary", { name: "Dev HUD" });
    expect(panel).toHaveTextContent("0.1.0 · ghostty abc123");
    expect(screen.getByRole("row", { name: /^paint/ })).toHaveTextContent("8.0");
    expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent("16.0");
    // Host (order 0) appears before the built-in Key latency section.
    const titles = screen.getAllByRole("heading").map((heading) => heading.textContent);
    expect(titles.slice(0, 2)).toEqual(["Host", "Key latency"]);

    unregister();
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(panel).not.toHaveTextContent("0.1.0");
  });
});
