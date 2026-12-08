import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";

import { MotionProvider } from "./motion/index.ts";
import { SegmentedToggleGroup, SegmentedToggleGroupItem } from "./segmented-toggle-group.tsx";

describe("SegmentedToggleGroup", () => {
  test("switches selection and moves the sliding thumb in uncontrolled mode", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <MotionProvider skipAnimations>
        <SegmentedToggleGroup
          type="single"
          defaultValue="pct"
          aria-label="Order size unit"
          onValueChange={onValueChange}
        >
          <SegmentedToggleGroupItem value="usd">$</SegmentedToggleGroupItem>
          <SegmentedToggleGroupItem value="pct">%</SegmentedToggleGroupItem>
        </SegmentedToggleGroup>
      </MotionProvider>,
    );

    const usd = screen.getByRole("radio", { name: "$" });
    const pct = screen.getByRole("radio", { name: "%" });
    expect(pct.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
    expect(usd.querySelector('[data-slot="segment-thumb"]')).toBeNull();

    await user.click(usd);

    expect(onValueChange).toHaveBeenCalledWith("usd");
    expect(usd).toBeChecked();
    expect(usd.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
    expect(pct.querySelector('[data-slot="segment-thumb"]')).toBeNull();
  });

  test("tracks controlled value updates and preserves the thumb when deselection is ignored", async () => {
    const user = userEvent.setup();
    function Controlled() {
      const [density, setDensity] = useState("comfortable");
      return (
        <MotionProvider skipAnimations>
          <SegmentedToggleGroup
            type="single"
            segmentSize="sm"
            aria-label="Density"
            value={density}
            onValueChange={(next) => {
              if (next) setDensity(next);
            }}
          >
            <SegmentedToggleGroupItem value="comfortable">Comfortable</SegmentedToggleGroupItem>
            <SegmentedToggleGroupItem value="compact">Compact</SegmentedToggleGroupItem>
          </SegmentedToggleGroup>
        </MotionProvider>
      );
    }

    render(<Controlled />);
    const comfortable = screen.getByRole("radio", { name: "Comfortable" });
    const compact = screen.getByRole("radio", { name: "Compact" });

    expect(comfortable.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
    // Clicking the active option sends "" which the controlled caller ignores; thumb must remain mounted.
    await user.click(comfortable);
    expect(comfortable.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();

    await user.click(compact);
    expect(compact).toBeChecked();
    expect(compact.querySelector('[data-slot="segment-thumb"]')).not.toBeNull();
    expect(comfortable.querySelector('[data-slot="segment-thumb"]')).toBeNull();
  });
});
