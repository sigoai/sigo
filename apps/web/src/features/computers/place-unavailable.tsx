import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** A place that this page cannot show: why, and what to do next. */
export function PlaceUnavailable({
  heading,
  detail,
  notice,
  children,
}: {
  heading: string;
  detail: ReactNode;
  /** A step that failed. */
  notice?: ReactNode;
  /** The next steps. */
  children: ReactNode;
}) {
  return (
    <section
      aria-label={heading}
      className="workbench-cover flex-1 items-center justify-center p-8 text-center"
    >
      <div className="flex max-w-md flex-col items-center gap-4">
        <h1 className="m-0 text-headline font-semibold text-fg">{heading}</h1>
        <p className="m-0 text-body text-fg-muted">{detail}</p>
        {notice}
        <div className="flex items-center gap-2">{children}</div>
      </div>
    </section>
  );
}

export function DevicesLink() {
  return (
    <Link
      to="/"
      search={{ settings: "devices" }}
      className="text-body text-fg-muted no-underline hover:underline"
    >
      Open Devices
    </Link>
  );
}

/** A link whose computer id cannot be one, for example because it was cut off when it was copied. */
export function BrokenComputerLink() {
  return (
    <PlaceUnavailable
      heading="This link does not work"
      detail="The computer address is invalid. Copy the whole link again, or check your computers in Settings > Devices."
    >
      <DevicesLink />
    </PlaceUnavailable>
  );
}
