import {
  formatApprovalCut,
  type ApprovalReview,
  type ApprovalReviewField,
} from "@sigo/bots/contract";
import { useRef } from "react";

import { CARD_CODE, CardSmallButton } from "./decision-card-parts.tsx";
import { cn } from "./lib/utils.ts";

/** Values that an approval uses, word for word. A long one ends with a mark of the cut. */
function ApprovalFields({ fields }: { readonly fields: readonly ApprovalReviewField[] }) {
  return fields.map((field) => (
    <div key={field.label} className="flex flex-col gap-1">
      {fields.length > 1 && <span className="text-label text-fg-muted">{field.label}</span>}
      <pre dir="ltr" aria-label={field.label} role="group" className={cn(CARD_CODE, "max-h-none")}>
        {field.text}
        {field.hidden > 0 && (
          <strong data-slot="approval-text-cut" className="block pt-1.5 font-sans font-semibold">
            {formatApprovalCut(field.hidden)}
          </strong>
        )}
      </pre>
    </div>
  ));
}

/** What an approval would do, word for word. */
export function ApprovalText({
  review,
  onShowFullText,
}: {
  readonly review: ApprovalReview;
  readonly onShowFullText: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={root}
      role="group"
      aria-label="What it will do"
      tabIndex={-1}
      data-slot="approval-text"
      className="mt-3 flex flex-col gap-2 outline-none group-data-bare/card:mt-2.5"
    >
      <ApprovalFields fields={review.fields} />
      {review.state === "closed" && (
        <CardSmallButton
          data-slot="approval-show-full-text"
          onClick={() => {
            onShowFullText();
            // The button goes away; the focus stays with the text it opened.
            root.current?.focus();
          }}
        >
          Show full text
        </CardSmallButton>
      )}
    </div>
  );
}
