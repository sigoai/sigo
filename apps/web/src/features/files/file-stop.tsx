import type { ReactNode } from "react";

import { Button } from "../../ui/index.ts";

/** Why there is nothing to show, and what to do about it (FilePeek board). */
export function FileStop({
  title,
  text,
  action,
}: {
  readonly title: string;
  readonly text: ReactNode;
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
}) {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-11 text-center"
    >
      <span className="text-body-xl font-semibold text-fg">{title}</span>
      <span className="mt-1 max-w-90 text-body text-balance text-fg-muted">{text}</span>
      {action && (
        <Button type="button" variant="primary" className="mt-4" onClick={action.run}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

const BARS = ["w-56", "w-72", "w-44", "w-64", "w-80", "w-32", "w-72", "w-52", "w-80", "w-40"];

/** Lines that are on the way. */
export function FileSkeleton({ label }: { readonly label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3 pt-4 pr-3.5 pl-17">
      {BARS.map((width, line) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- The bars never change.
          key={line}
          aria-hidden="true"
          className={`h-2 max-w-full rounded-capsule bg-fill-regular ${width}`}
        />
      ))}
    </div>
  );
}
