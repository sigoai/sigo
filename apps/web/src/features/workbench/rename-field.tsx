import { MAX_LAYOUT_NAME_LENGTH } from "@sigo/layout/contract";
import { useLayoutEffect, useRef } from "react";

/** The name keeps its place, and the field opens over it (decision 0144). */
export function RenameField({ name, onDone }: { name: string; onDone: (name?: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.select(), []);
  return (
    <input
      ref={field}
      aria-label="Rename"
      defaultValue={name}
      maxLength={MAX_LAYOUT_NAME_LENGTH}
      onBlur={({ currentTarget }) => onDone(currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") onDone(event.currentTarget.value);
        if (event.key === "Escape") onDone();
      }}
      className="absolute inset-y-0.5 right-1 left-6.5 z-1 min-w-0 rounded-inner border border-line-well-focus bg-surface-ground px-0.75 text-label font-medium text-fg outline-none"
    />
  );
}
