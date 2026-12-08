import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon, MinusIcon } from "lucide-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

// Unchecked: transparent background + control-edge border; checked: solid primary fill with primary-foreground checkmark.
const checkboxVariants = cva(
  "peer shrink-0 cursor-pointer rounded-tile border border-line-control bg-transparent transition-colors outline-none focus-visible:border-line-focus focus-visible:ring-[3px] focus-visible:ring-line-focus/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-fill-primary data-[state=checked]:bg-fill-primary data-[state=checked]:text-fg-on-primary data-[state=indeterminate]:border-fill-primary data-[state=indeterminate]:bg-fill-primary data-[state=indeterminate]:text-fg-on-primary",
  {
    variants: {
      size: {
        sm: "size-3.5",
        md: "size-4",
      },
    },
    defaultVariants: { size: "sm" },
  },
);

const iconSizeMap = { sm: "size-2.5", md: "size-3" } as const;

function Checkbox({
  ref,
  className,
  checked,
  size = "sm",
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & VariantProps<typeof checkboxVariants>) {
  return (
    <CheckboxPrimitive.Root
      ref={ref}
      data-slot="checkbox"
      data-size={size}
      className={cn(checkboxVariants({ size }), className)}
      {...(checked !== undefined && { checked })}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current"
      >
        {checked === "indeterminate" ? (
          <MinusIcon className={`${iconSizeMap[size ?? "sm"]} text-current`} />
        ) : (
          <CheckIcon className={`${iconSizeMap[size ?? "sm"]} text-current`} />
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox, checkboxVariants };
