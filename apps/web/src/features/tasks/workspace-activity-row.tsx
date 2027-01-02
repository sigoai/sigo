import type { ReactNode } from "react";

const timestamp = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function WorkspaceActivityRow({
  actor,
  children,
  createdAt,
  eventKind,
  slot,
}: {
  readonly actor: string;
  readonly children: ReactNode;
  readonly createdAt: number;
  readonly eventKind: string;
  readonly slot: string;
}) {
  const date = new Date(createdAt);
  return (
    <li data-slot={slot} data-event-kind={eventKind} className="py-1.5 text-body wrap-anywhere">
      <p className="m-0 text-pretty">{children}</p>
      <p className="m-0 text-label leading-4 text-fg-subtle tabular-nums">
        {actor},{" "}
        <time dateTime={date.toISOString()} title={date.toISOString()}>
          {timestamp.format(date)}
        </time>
      </p>
    </li>
  );
}
