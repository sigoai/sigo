import { COPY_RESULT_PLACE, type ResultPlace } from "@sigo/bots/contract";

import { CardSmallButton } from "./decision-card-parts.tsx";
import { copyText } from "./lib/clipboard.ts";
import { useCopied } from "./use-copied.ts";

/** Where an accepted result is. A page cannot open a folder or a repository of the computer. */
export function ReviewResultLine({
  place: { text, copy: target },
}: {
  readonly place: ResultPlace;
}) {
  const [copied, copy] = useCopied();
  return (
    <p className="m-0 flex items-center gap-3 text-fg-muted">
      <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
      {target && (
        <CardSmallButton
          className="self-center"
          onClick={() => copy(() => copyText(target.value, `Could not copy the ${target.what}`))}
        >
          {copied ? "Copied" : COPY_RESULT_PLACE[target.what]}
        </CardSmallButton>
      )}
    </p>
  );
}
