import { BrandMark, isBrandMark } from "./brand-marks.tsx";
import { cn } from "./lib/utils.ts";

/**
 * A service that a Bot can use: its own mark in one color. A server that was added by URL, and a
 * service without a mark here, gets the plug. The name always stands beside it.
 */
export function ConnectorMark({
  mark,
  quiet = false,
  className,
}: {
  /** The `mark` of a catalog entry; undefined for a server that was added by URL. */
  readonly mark: string | undefined;
  /** Its computer is offline, or the Bot does not use it. */
  readonly quiet?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const classes = cn("size-4 flex-none", quiet ? "text-fg-subtle" : "text-fg", className);
  if (isBrandMark(mark)) return <BrandMark brand={mark} className={classes} />;
  return (
    <svg
      data-slot="connector-plug"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={classes}
    >
      <path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" />
    </svg>
  );
}
