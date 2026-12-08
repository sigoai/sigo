import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "./lib/utils.ts";

const kbdVariants = cva(
  "pointer-events-none inline-flex w-fit items-center justify-center gap-1 font-sans select-none [&_svg:not([class*='size-'])]:size-3",
  {
    variants: {
      variant: {
        default:
          "h-5 min-w-5 rounded-inner bg-fill-regular px-1 text-label font-medium text-fg-muted [[data-slot=tooltip-content]_&]:bg-current/10 [[data-slot=tooltip-content]_&]:text-inherit",
        capsule:
          "min-h-5 rounded-capsule bg-fill-strong px-2 py-0.5 text-body font-normal text-fg-muted",
        plain: "h-auto min-w-0 bg-transparent p-0 text-caption font-normal text-current opacity-70",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Kbd({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"kbd"> & VariantProps<typeof kbdVariants>) {
  return (
    <kbd
      data-slot="kbd"
      data-variant={variant ?? "default"}
      className={cn(kbdVariants({ variant }), className)}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup, kbdVariants };
