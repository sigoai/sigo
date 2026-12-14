import { SegmentedToggleGroup, SegmentedToggleGroupItem } from "../../ui/index.ts";
import type { PlacementChoice } from "./new-terminal.ts";

// Placement section of the New terminal dialog: a new Tab, or a split when the focused pane allows it.

export function NewTerminalPlacement({
  where,
  splittable,
  onPlacement,
}: {
  where: PlacementChoice;
  /** The focused pane can receive a split on the chosen target. */
  splittable: boolean;
  onPlacement: (placement: PlacementChoice) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label font-medium text-fg-muted">Place</span>
      <SegmentedToggleGroup
        type="single"
        segmentSize="sm"
        aria-label="Placement"
        className="h-8.5 w-full"
        value={where}
        onValueChange={(value) => {
          if (value === "tab" || value === "right" || value === "down") onPlacement(value);
        }}
      >
        <SegmentedToggleGroupItem value="tab" className="h-full flex-1 text-body">
          New tab
        </SegmentedToggleGroupItem>
        <SegmentedToggleGroupItem
          value="right"
          className="h-full flex-1 text-body"
          disabled={!splittable}
        >
          Split right
        </SegmentedToggleGroupItem>
        <SegmentedToggleGroupItem
          value="down"
          className="h-full flex-1 text-body"
          disabled={!splittable}
        >
          Split below
        </SegmentedToggleGroupItem>
      </SegmentedToggleGroup>
    </div>
  );
}
