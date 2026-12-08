import { cva, type VariantProps } from "class-variance-authority";
import { Toggle as TogglePrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

const toggleVariants = cva(
  "inline-flex w-fit shrink-0 cursor-pointer items-center justify-center font-medium whitespace-nowrap transition-colors outline-none disabled:pointer-events-none disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: [
          "text-fg",
          "hover:bg-fill-strong hover:text-fg",
          "data-[state=on]:bg-fill-strong",
          "disabled:bg-transparent disabled:text-fg-muted data-[state=on]:disabled:bg-transparent",
        ],
        outline: [
          "border border-line-input text-fg",
          "hover:bg-fill-strong hover:text-fg",
          "data-[state=on]:bg-fill-strong",
          "disabled:border-line disabled:bg-transparent disabled:text-fg-muted data-[state=on]:disabled:bg-transparent",
        ],
        text: [
          "text-fg-muted",
          "hover:text-fg",
          "data-[state=on]:font-semibold data-[state=on]:text-fill-primary",
          "disabled:text-fg-muted",
        ],
      },
      size: {
        sm: "h-[26px] gap-1 rounded-capsule px-1.5 py-1 text-label leading-[18px] [&_svg:not([class*='size-'])]:size-4",
        default:
          "h-[34px] gap-1.5 rounded-capsule px-2 py-1.5 text-body leading-[22px] [&_svg:not([class*='size-'])]:size-5",
        lg: "h-10 gap-2 rounded-capsule px-3 py-[9px] text-body leading-[22px] [&_svg:not([class*='size-'])]:size-5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ToggleProps = Omit<
  React.ComponentPropsWithoutRef<typeof TogglePrimitive.Root>,
  "children" | "pressed" | "defaultPressed"
> &
  VariantProps<typeof toggleVariants> & {
    /** Whether checked (controlled) */
    checked?: boolean;
    /** Whether checked by default (uncontrolled) */
    defaultChecked?: boolean;
    /** Callback when checked state changes */
    onCheckedChange?: (checked: boolean) => void;
    /** Icon element */
    iconInstance?: React.ReactNode;
    /** Text label; omit for icon-only mode */
    label?: React.ReactNode;
  };

const Toggle = React.forwardRef<React.ElementRef<typeof TogglePrimitive.Root>, ToggleProps>(
  (
    {
      className,
      variant,
      size,
      checked,
      defaultChecked,
      onCheckedChange,
      iconInstance,
      label,
      ...props
    },
    ref,
  ) => {
    return (
      <TogglePrimitive.Root
        ref={ref}
        data-slot="toggle"
        {...(checked !== undefined && { pressed: checked })}
        {...(defaultChecked !== undefined && { defaultPressed: defaultChecked })}
        {...(onCheckedChange !== undefined && { onPressedChange: onCheckedChange })}
        className={cn(
          toggleVariants({ variant, size }),
          !label && "hover:bg-transparent data-[state=on]:bg-transparent",
          className,
        )}
        {...props}
      >
        {iconInstance}
        {label}
      </TogglePrimitive.Root>
    );
  },
);
Toggle.displayName = "Toggle";

export { Toggle, toggleVariants };
