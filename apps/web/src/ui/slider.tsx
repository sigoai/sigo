import { Slider as SliderPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

export interface SliderProps extends React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root> {
  trackClassName?: string;
  trackExtra?: React.ReactNode;
  trackExtraClassName?: string;
  rootExtra?: React.ReactNode;
  rootExtraClassName?: string;
  rangeClassName?: string;
  thumbAriaLabel?: string;
  thumbAriaValueMin?: number;
  thumbAriaValueNow?: number;
  thumbAriaValueText?: string;
  thumbClassName?: string;
  valueSuffix?: string;
  thumbValueLabel?: string;
}

const Slider = React.forwardRef<React.ElementRef<typeof SliderPrimitive.Root>, SliderProps>(
  (
    {
      className,
      trackClassName,
      trackExtra,
      trackExtraClassName,
      rootExtra,
      rootExtraClassName,
      rangeClassName,
      thumbAriaLabel,
      thumbAriaValueMin,
      thumbAriaValueNow,
      thumbAriaValueText,
      thumbClassName,
      valueSuffix,
      thumbValueLabel,
      ...props
    },
    ref,
  ) => {
    return (
      <SliderPrimitive.Root
        ref={ref}
        data-slot="slider"
        className={cn(
          "group relative flex w-full touch-none items-center select-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
          className,
        )}
        {...props}
      >
        {/* The track line is only 2px tall; expand the hit target 7px above and below using a transparent pseudo-element on Track. */}
        <SliderPrimitive.Track
          data-slot="slider-track"
          className={cn(
            "relative h-0.5 w-full grow rounded-capsule bg-fill-regular before:absolute before:inset-x-0 before:-inset-y-[7px] before:content-['']",
            trackClassName,
          )}
        >
          <SliderPrimitive.Range
            data-slot="slider-range"
            className={cn("absolute h-full rounded-capsule bg-fill-primary", rangeClassName)}
          />
          {trackExtra && (
            <div className={cn("absolute inset-0 overflow-visible", trackExtraClassName)}>
              {trackExtra}
            </div>
          )}
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          {...(thumbAriaLabel === undefined ? {} : { "aria-label": thumbAriaLabel })}
          {...(thumbAriaValueMin === undefined ? {} : { "aria-valuemin": thumbAriaValueMin })}
          {...(thumbAriaValueNow === undefined ? {} : { "aria-valuenow": thumbAriaValueNow })}
          {...(thumbAriaValueText === undefined ? {} : { "aria-valuetext": thumbAriaValueText })}
          data-slot="slider-thumb"
          data-slider-value={thumbValueLabel ?? `${props.value?.[0] ?? ""}${valueSuffix ?? ""}`}
          className={cn(
            "block size-4 cursor-pointer rounded-capsule border-2 border-fg bg-surface-canvas -indent-96 transition-colors focus-visible:outline-hidden",
            "relative before:absolute before:bottom-full before:left-1/2 before:hidden before:-translate-x-1/2 before:-translate-y-2 before:rounded-inner before:bg-surface-tooltip before:px-2 before:py-1 before:indent-0 before:text-label before:leading-4.5 before:whitespace-nowrap before:text-fg-on-tooltip before:content-[attr(data-slider-value)]",
            "after:absolute after:bottom-full after:left-1/2 after:hidden after:size-0 after:-translate-x-1/2 after:translate-y-1 after:border-8 after:border-solid after:border-transparent after:border-t-surface-tooltip after:content-['']",
            "group-data-disabled:pointer-events-none group-data-disabled:cursor-not-allowed",
            "group-not-data-disabled:hover:before:block group-not-data-disabled:hover:after:block",
            thumbClassName,
          )}
        />
        {rootExtra && <div className={cn("absolute inset-0", rootExtraClassName)}>{rootExtra}</div>}
      </SliderPrimitive.Root>
    );
  },
);
Slider.displayName = "Slider";

export { Slider };
