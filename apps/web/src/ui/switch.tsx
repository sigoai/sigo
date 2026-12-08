import { Switch as SwitchPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

const sizeMap = {
  sm: {
    track: "h-[18px] w-8",
    thumb: "size-3.5 data-[state=checked]:translate-x-3.5",
  },
  md: {
    track: "h-5 w-9",
    thumb: "size-4 data-[state=checked]:translate-x-4",
  },
} as const;

type SwitchBaseProps = Omit<
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>,
  "children"
>;

type DefaultSwitchProps = SwitchBaseProps & {
  variant?: "default";
  size?: "sm" | "md";
  label?: string;
  description?: string;
  options?: never;
};

type SegmentedSwitchProps = SwitchBaseProps & {
  variant: "segmented";
  options: [string, string];
  size?: never;
  label?: never;
  description?: never;
};

type SwitchProps = DefaultSwitchProps | SegmentedSwitchProps;

const Switch = React.forwardRef<React.ElementRef<typeof SwitchPrimitive.Root>, SwitchProps>(
  (props, ref) => {
    const { variant = "default", className, id, ...rest } = props;
    const generatedId = React.useId();

    if (variant === "segmented") {
      const { options, ...switchProps } = rest as Omit<
        SegmentedSwitchProps,
        "variant" | "className" | "id"
      >;
      return (
        <SwitchPrimitive.Root
          ref={ref}
          id={id}
          data-slot="switch"
          data-variant="segmented"
          className={cn(
            "group inline-flex h-5 w-10 shrink-0 cursor-pointer items-center rounded-capsule bg-fill-strong p-0.5 transition-colors outline-none",
            "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
          {...switchProps}
        >
          <span
            className="flex h-4 w-[18px] items-center justify-center rounded-capsule text-label transition-colors duration-200 group-data-[state=checked]:text-fg group-data-[state=unchecked]:bg-fill-primary group-data-[state=unchecked]:text-fg-on-primary"
            aria-hidden
          >
            {options[0]}
          </span>
          <span
            className="flex h-4 w-[18px] items-center justify-center rounded-capsule text-caption transition-colors duration-200 group-data-[state=checked]:bg-fill-primary group-data-[state=checked]:text-fg-on-primary group-data-[state=unchecked]:text-fg"
            aria-hidden
          >
            {options[1]}
          </span>
          <SwitchPrimitive.Thumb className="hidden" />
        </SwitchPrimitive.Root>
      );
    }

    const {
      size = "sm",
      label,
      description,
      ...switchProps
    } = rest as Omit<DefaultSwitchProps, "variant" | "className" | "id">;
    const switchId = id || generatedId;
    const { track, thumb } = sizeMap[size];

    const switchEl = (
      <SwitchPrimitive.Root
        ref={ref}
        id={switchId}
        data-slot="switch"
        className={cn(
          "peer inline-flex shrink-0 cursor-pointer items-center rounded-capsule p-0.5 transition-colors duration-200 outline-none",
          "bg-fill-switch-off",
          "focus-visible:ring-4 focus-visible:ring-line-focus",
          "data-[state=checked]:bg-fill-switch-on",
          "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
          track,
          !label && className,
        )}
        {...switchProps}
      >
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className={cn(
            "pointer-events-none block rounded-capsule bg-fill-switch-thumb transition-transform duration-200 data-[state=checked]:bg-fg-on-primary data-[state=unchecked]:translate-x-0",
            thumb,
          )}
        />
      </SwitchPrimitive.Root>
    );

    if (!label) return switchEl;

    return (
      <div className={cn("inline-flex items-start gap-2", className)}>
        {switchEl}
        <div className="flex flex-col">
          <label
            htmlFor={switchId}
            className={cn(
              "cursor-pointer font-medium text-fg",
              size === "sm" ? "text-label leading-[18px]" : "text-body leading-[22px]",
            )}
          >
            {label}
          </label>
          {description && (
            <span
              className={cn(
                "text-fg-muted",
                size === "sm" ? "text-label leading-[18px]" : "text-body leading-[22px]",
              )}
            >
              {description}
            </span>
          )}
        </div>
      </div>
    );
  },
);
Switch.displayName = "Switch";

export { Switch };
export type { SwitchProps };
