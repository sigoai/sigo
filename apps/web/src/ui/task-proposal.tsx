import {
  attachmentFact,
  formatApprovalCut,
  type ApprovalReview,
  type ApprovalReviewField,
  type BotAttachment,
} from "@sigo/bots/contract";
import { useRef } from "react";

import { CardSmallButton, CardText } from "./decision-card-parts.tsx";

/**
 * A Task that the Bot proposes because somebody asked for it in an Outside conversation (decision 0219): what it is, what
 * makes it done, and what its agent gets with `Start` (decision 0237). Its words come from other people, so they are plain text and a cut is marked.
 */
export function TaskProposal({
  review,
  files,
  onShowFullText,
}: {
  readonly review: ApprovalReview;
  readonly files?: readonly BotAttachment[] | undefined;
  readonly onShowFullText: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [description, ...checks] = review.fields;
  return (
    <div
      ref={root}
      role="group"
      aria-label="Proposed Task"
      tabIndex={-1}
      className="flex flex-col outline-none"
    >
      {description && (
        <CardText raw>
          <Words field={description} />
        </CardText>
      )}
      <h4 className="m-0 mt-2.5 text-label font-medium text-fg-muted">It is done when</h4>
      <ul className="m-0 list-disc pl-4.5">
        {checks.map((field) => (
          <li key={field.label} className="mt-1 wrap-anywhere whitespace-pre-wrap">
            <Words field={field} />
          </li>
        ))}
      </ul>
      {files && files.length > 0 && (
        <>
          <h4 className="m-0 mt-2.5 text-label font-medium text-fg-muted">Files for the agent</h4>
          <ul aria-label="Files for the agent" className="m-0 list-disc pl-4.5">
            {files.map((file) => (
              // The whole name: it is decided on it.
              <li key={file.id} className="mt-1 wrap-anywhere">
                <bdi>{file.name}</bdi> <span className="text-fg-muted">{attachmentFact(file)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {review.state === "closed" && (
        <CardSmallButton
          className="mt-2.5"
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

function Words({ field }: { readonly field: ApprovalReviewField }) {
  return (
    <>
      <bdi>{field.text}</bdi>
      {field.hidden > 0 && (
        <strong className="block pt-1 text-label font-semibold text-fg">
          {formatApprovalCut(field.hidden)}
        </strong>
      )}
    </>
  );
}
