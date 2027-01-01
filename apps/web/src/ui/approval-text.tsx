import type { ApprovalReview } from "@sigo/bots/contract";

import { CARD_CODE } from "./decision-card-parts.tsx";
import { cn } from "./lib/utils.ts";

/** What an approval would do, word for word and whole. The part of the card around it scrolls. */
export function ApprovalText({ review: { fields } }: { readonly review: ApprovalReview }) {
  return (
    <div
      role="group"
      aria-label="What it will do"
      data-slot="approval-text"
      className="mt-3 flex flex-col gap-2 group-data-bare/card:mt-2.5"
    >
      {fields.map(({ label, text }) => (
        <div key={label} className="flex flex-col gap-1">
          {fields.length > 1 && <span className="text-label text-fg-muted">{label}</span>}
          <pre
            dir="ltr"
            aria-label={label}
            role="group"
            className={cn(CARD_CODE, "max-h-none ring-inset")}
          >
            {text}
          </pre>
        </div>
      ))}
    </div>
  );
}
