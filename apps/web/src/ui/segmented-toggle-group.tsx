/**
 * Capsule segmented toggle (decision 0055): light capsule well with a flat sliding thumb (decision 0059);
 * items are muted by default and slide a shared `fill-segment-on` thumb via Motion `layoutId` in single-select mode.
 * - `xs` (default): small inline toggles such as `$` / `%` in watchlist bars, item height 18.
 * - `sm`: single-select toggles on the right of settings rows (DeskAppearance "Comfortable / Compact", "Collapsed / Expanded") and pane header "Terminal / Chat", item height 26.
 */
import { createContext, use, useState, type ComponentProps } from "react";

import { cn } from "./lib/utils.ts";
import { SlidingThumb, SlidingThumbGroup } from "./motion/index.ts";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group.tsx";

type SegmentSize = "xs" | "sm";

interface SegmentContextValue {
  size: SegmentSize;
  activeValue: string | undefined;
  sliding: boolean;
}

const SegmentContext = createContext<SegmentContextValue>({
  size: "xs",
  activeValue: undefined,
  sliding: false,
});

const WELL = "relative isolate rounded-capsule bg-fill-regular p-0.5";

// Foreground text switches to primary on active; the flat `fill-segment-on` thumb (decision 0059) is rendered by `SlidingThumb` in single-select mode.
const THUMB_TEXT = "data-[state=on]:text-fg";

const ITEM: Record<SegmentSize, string> = {
  xs: cn(
    "h-4.5 min-w-5.5 rounded-capsule px-2 py-0 text-label leading-4 font-normal text-fg-muted",
    THUMB_TEXT,
    "data-[state=on]:font-medium",
  ),
  sm: cn(
    "h-6.5 rounded-capsule px-3.5 py-0 text-body-sm font-normal text-fg-muted",
    THUMB_TEXT,
    "data-[state=on]:font-semibold",
  ),
};

export function SegmentedToggleGroup({
  className,
  segmentSize = "xs",
  ...props
}: ComponentProps<typeof ToggleGroup> & { segmentSize?: SegmentSize }) {
  const [uncontrolledValue, setUncontrolledValue] = useState(() =>
    props.type === "single" ? (props.defaultValue ?? "") : "",
  );

  if (props.type === "single") {
    const { onValueChange, value, ...rest } = props;
    const activeValue = value ?? uncontrolledValue;
    return (
      <SlidingThumbGroup>
        <SegmentContext value={{ size: segmentSize, activeValue, sliding: true }}>
          <ToggleGroup
            variant="text"
            size="sm"
            spacing={0.5}
            className={cn(WELL, className)}
            {...(value !== undefined && { value })}
            onValueChange={(next: string) => {
              if (value === undefined) setUncontrolledValue(next);
              onValueChange?.(next);
            }}
            {...rest}
          />
        </SegmentContext>
      </SlidingThumbGroup>
    );
  }

  return (
    <SegmentContext value={{ size: segmentSize, activeValue: undefined, sliding: false }}>
      <ToggleGroup
        variant="text"
        size="sm"
        spacing={0.5}
        className={cn(WELL, className)}
        {...props}
      />
    </SegmentContext>
  );
}

export function SegmentedToggleGroupItem({
  className,
  children,
  value,
  ...props
}: ComponentProps<typeof ToggleGroupItem>) {
  const { size, activeValue, sliding } = use(SegmentContext);
  const selected = sliding && activeValue === value;
  return (
    <ToggleGroupItem
      value={value}
      className={cn(
        ITEM[size],
        sliding
          ? "relative focus:z-auto focus-visible:z-auto"
          : "data-[state=on]:bg-fill-segment-on",
        className,
      )}
      {...props}
    >
      {selected && <SlidingThumb />}
      <span className="relative z-10">{children}</span>
    </ToggleGroupItem>
  );
}
