import {
  formatApprovalCut,
  type ApprovalReview,
  type ApprovalReviewField,
} from "@sigo/bots/contract";
import { useRef } from "react";

import { BTN_BASE } from "./bot-decision-card-shared.tsx";
import { cn } from "./lib/utils.ts";

/** Values that an approval uses, word for word. A long one ends with a mark of the cut. */
export function ApprovalFields({
  fields,
  stale = false,
}: {
  readonly fields: readonly ApprovalReviewField[];
  readonly stale?: boolean;
}) {
  return fields.map((field) => (
    <div key={field.label} className="flex flex-col gap-1">
      <span className="text-label text-fg-subtle">{field.label}</span>
      <pre
        dir="ltr"
        className={cn(
          "m-0 rounded-inner bg-surface-terminal px-2.5 py-2 font-mono text-label break-all whitespace-pre-wrap",
          stale ? "text-fg-terminal-dim" : "text-fg-terminal",
        )}
      >
        {field.text}
        {field.hidden > 0 && (
          <strong data-slot="approval-text-cut" className="block pt-1 font-sans font-semibold">
            {formatApprovalCut(field.hidden)}
          </strong>
        )}
      </pre>
    </div>
  ));
}

/** Shows every cut value whole; what it opened has to be on the page before an approval. */
export function ShowFullTextButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <button
      type="button"
      data-slot="approval-show-full-text"
      onClick={onClick}
      className={cn(
        BTN_BASE,
        "self-start bg-fill-regular font-medium text-fg hover:bg-fill-strong",
      )}
    >
      Show full text
    </button>
  );
}

/** The pending action of a guardrail card. */
export function ApprovalText({
  review,
  stale,
  onShowFullText,
}: {
  readonly review: ApprovalReview;
  readonly stale: boolean;
  readonly onShowFullText: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={root}
      role="group"
      aria-label="Pending action"
      tabIndex={-1}
      data-slot="approval-text"
      className="flex flex-col gap-2 outline-none"
    >
      <ApprovalFields fields={review.fields} stale={stale} />
      {review.state === "closed" && (
        <ShowFullTextButton
          onClick={() => {
            onShowFullText();
            // The button goes away; the focus stays with the text it opened.
            root.current?.focus();
          }}
        />
      )}
    </div>
  );
}
