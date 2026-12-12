import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runShortcut, startShortcuts } from "./shortcuts.ts";
import { useSpacesQuickSwitch, type SpacesQuickSwitchActions } from "./use-spaces-quick-switch.ts";

// Quick switch runs only on macOS Desktop (ADR-0065); elsewhere the `search-spaces` key only opens the Spaces Scope.

function Palette({
  quickSwitch,
  actions,
}: {
  quickSwitch: boolean;
  actions: SpacesQuickSwitchActions;
}) {
  const state = useSpacesQuickSwitch({ open: true, inSpaces: true, quickSwitch }, actions);
  return <output aria-label="switching">{String(state.switching)}</output>;
}

function actions() {
  return {
    openSpaces: vi.fn(),
    advance: vi.fn(),
    selectionAvailable: () => true,
    commit: vi.fn(),
    dismiss: vi.fn(),
  } satisfies SpacesQuickSwitchActions;
}

describe("Spaces quick switch", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = startShortcuts(undefined);
  });
  afterEach(() => stop());

  it("advances on a second press while Cmd is held, and opens on release, on macOS Desktop", () => {
    const run = actions();
    const { getByLabelText } = render(<Palette quickSwitch actions={run} />);
    act(() => void runShortcut("search-spaces"));
    act(() => void runShortcut("search-spaces"));
    expect(run.openSpaces).toHaveBeenCalledTimes(1);
    expect(run.advance).toHaveBeenCalledTimes(1);
    expect(getByLabelText("switching").textContent).toBe("true");
    act(() => void window.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" })));
    expect(run.commit).toHaveBeenCalledTimes(1);
  });

  it("only opens the Spaces Scope elsewhere: no quick switch, nothing on modifier release", () => {
    const run = actions();
    const { getByLabelText } = render(<Palette quickSwitch={false} actions={run} />);
    act(() => void runShortcut("search-spaces"));
    act(() => void runShortcut("search-spaces"));
    expect(run.openSpaces).toHaveBeenCalledTimes(2);
    expect(run.advance).not.toHaveBeenCalled();
    expect(getByLabelText("switching").textContent).toBe("false");
    for (const key of ["Meta", "Control"])
      act(() => void window.dispatchEvent(new KeyboardEvent("keyup", { key })));
    expect(run.commit).not.toHaveBeenCalled();
  });
});
