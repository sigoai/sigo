import type { TextRange } from "@sigo/tasks/contract";
import type { ReactNode } from "react";

/** A text with what `Find in view` matched in it marked. The fill moves no letter, whatever the weight of the text is. */
export function FoundText({
  text,
  ranges,
}: {
  readonly text: string;
  readonly ranges?: readonly TextRange[] | undefined;
}) {
  if (!ranges?.length) return text;
  const parts: ReactNode[] = [];
  let end = 0;
  for (const range of ranges) {
    parts.push(
      text.slice(end, range.start),
      <mark key={range.start} className="bg-fill-primary-dim text-inherit">
        {text.slice(range.start, range.end)}
      </mark>,
    );
    end = range.end;
  }
  return (
    <>
      {parts}
      {text.slice(end)}
    </>
  );
}
