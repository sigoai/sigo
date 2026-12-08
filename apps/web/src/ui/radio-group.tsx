import { Check } from "lucide-react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

const RadioGroup = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>
>(({ className, ...props }, ref) => {
  return (
    <RadioGroupPrimitive.Root
      ref={ref}
      data-slot="radio-group"
      className={cn("grid gap-3", className)}
      {...props}
    />
  );
});
RadioGroup.displayName = "RadioGroup";

const RadioGroupItem = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item>
>(({ className, ...props }, ref) => {
  return (
    <RadioGroupPrimitive.Item
      ref={ref}
      data-slot="radio-group-item"
      className={cn(
        // Transparent background, ring drawn with inset box-shadow -- 1.5px control-edge unchecked, 5px primary thick ring checked.
        "aspect-square size-4 shrink-0 rounded-capsule bg-transparent ring-[1.5px] ring-line-control transition-shadow outline-none ring-inset",
        "data-[state=checked]:ring-[5px] data-[state=checked]:ring-fill-primary",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-focus/50",
        "disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-danger",
        className,
      )}
      {...props}
    />
  );
});
RadioGroupItem.displayName = "RadioGroupItem";

/** Full-row selectable radio option (for text list choices): shows a checkmark when checked instead of a circular ring. */
const RadioGroupRow = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item>
>(({ className, children, ...props }, ref) => {
  return (
    <RadioGroupPrimitive.Item
      ref={ref}
      data-slot="radio-group-row"
      className={cn(
        "flex min-h-row-dense w-full cursor-pointer items-center gap-2 rounded-row px-2 text-left text-body outline-none",
        "hover:bg-fill-faint disabled:cursor-not-allowed disabled:opacity-50",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-focus/50",
        className,
      )}
      {...props}
    >
      <span className="flex-1">{children}</span>
      <RadioGroupPrimitive.Indicator asChild>
        <Check className="size-3.5 shrink-0 text-fill-primary" aria-hidden="true" />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  );
});
RadioGroupRow.displayName = "RadioGroupRow";

export { RadioGroup, RadioGroupItem, RadioGroupRow };
