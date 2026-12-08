import { ChevronDownIcon } from "lucide-react";
import * as React from "react";

import { cn } from "./lib/utils.ts";

function NativeSelect({
  className,
  size = "default",
  ...props
}: Omit<React.ComponentProps<"select">, "size"> & { size?: "sm" | "default" }) {
  return (
    <div
      className="group/native-select relative w-fit has-[select:disabled]:opacity-50"
      data-slot="native-select-wrapper"
    >
      <select
        data-slot="native-select"
        data-size={size}
        className={cn(
          "h-8.5 w-full min-w-0 cursor-pointer appearance-none rounded-capsule border-0 bg-fill-regular py-1 pr-8 pl-3 text-body text-fg shadow-none transition-[color,background-color,box-shadow] outline-none selection:bg-fill-primary selection:text-fg-on-primary placeholder:text-fg-muted hover:bg-fill-regular/80 disabled:pointer-events-none disabled:cursor-not-allowed data-[size=sm]:h-6.5 data-[size=sm]:py-0 data-[size=sm]:pl-2.5",
          "focus-visible:ring-[3px] focus-visible:ring-line-focus/50",
          "aria-invalid:ring-2 aria-invalid:ring-danger/40",
          className,
        )}
        {...props}
      />
      <ChevronDownIcon
        className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-fg-muted select-none"
        aria-hidden="true"
        data-slot="native-select-icon"
      />
    </div>
  );
}

function NativeSelectOption({ ...props }: React.ComponentProps<"option">) {
  return <option data-slot="native-select-option" {...props} />;
}

function NativeSelectOptGroup({ className, ...props }: React.ComponentProps<"optgroup">) {
  return <optgroup data-slot="native-select-optgroup" className={cn(className)} {...props} />;
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
