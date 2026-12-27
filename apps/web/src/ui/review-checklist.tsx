import {
  checklistView,
  HIDE_COMMAND,
  NO_CHECKLIST,
  SHOW_COMMAND,
  unprovenMark,
  VERDICT_LABEL,
  verdictBasis,
  type ChecklistItemView,
} from "@sigo/bots/contract";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { CardSmallButton, VerdictMark } from "./decision-card-parts.tsx";
import { cn } from "./lib/utils.ts";

const LABEL = "m-0 text-label font-medium text-fg-muted";
const ROW_FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

export function ReviewChecklist({
  items,
  onOpenPreview,
}: {
  readonly items: readonly ChecklistItemView[];
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const [unfolded, setUnfolded] = useState(false);
  if (items.length === 0)
    return <p className="m-0 mt-4 text-body-lg leading-5.25 text-fg-muted">{NO_CHECKLIST}</p>;
  const { shown, folded, notMet } = checklistView(items);
  const mark = unprovenMark(items);
  return (
    <>
      {mark && (
        <p
          data-slot="review-unproven"
          className="m-0 mt-3.5 flex items-center gap-2 self-start rounded-capsule bg-fill-strong py-1.25 pr-3 pl-2 font-semibold text-fg"
        >
          <VerdictMark verdict={notMet > 0 ? "not_met" : "not_verified"} className="size-4" />
          {mark}
        </p>
      )}
      <h4 className={cn(LABEL, "mt-4.5 mb-0.5")}>What you asked for</h4>
      <ul className="m-0 flex list-none flex-col p-0">
        {[...shown, ...(unfolded ? folded : [])].map((item) => (
          <ChecklistRow key={item.id} item={item} onOpenPreview={onOpenPreview} />
        ))}
      </ul>
      {folded.length > 0 && !unfolded && (
        <button
          type="button"
          aria-expanded="false"
          onClick={() => setUnfolded(true)}
          className={cn(
            "ml-5 flex min-h-8 cursor-pointer items-center gap-1.5 self-start rounded-row border-0 bg-transparent px-2 text-body-lg leading-5.25 text-fg-muted hover:bg-fill-regular hover:text-fg",
            ROW_FOCUS,
          )}
        >
          {folded.length} more {folded.length === 1 ? "is" : "are"} met
          <ChevronRight aria-hidden="true" className="size-3" />
        </button>
      )}
    </>
  );
}

function ChecklistRow({
  item,
  onOpenPreview,
}: {
  readonly item: ChecklistItemView;
  readonly onOpenPreview: (() => void) | undefined;
}) {
  const met = item.verdict === "met";
  const [whole, setWhole] = useState(false);
  return (
    <li className="flex items-start gap-2.5 py-1.5 text-body-lg leading-5.25">
      <VerdictMark verdict={item.verdict} className="mt-px size-4.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("wrap-anywhere", !met && "font-semibold")}>{item.text}</span>
        <span className="text-body leading-5 wrap-anywhere text-fg-muted">
          {verdictBasis(item, onOpenPreview !== undefined)}
        </span>
        {item.verdict !== "not_verified" && item.wholeCommand && (
          <>
            {whole && (
              <pre className="m-0 mt-2 max-h-70 overflow-auto rounded-row bg-fill-faint px-3 py-2.5 font-mono text-label wrap-anywhere whitespace-pre-wrap text-fg">
                {item.wholeCommand}
              </pre>
            )}
            <CardSmallButton
              className="mt-2"
              aria-expanded={whole}
              onClick={() => setWhole((open) => !open)}
            >
              {whole ? HIDE_COMMAND : SHOW_COMMAND}
            </CardSmallButton>
          </>
        )}
        {item.verdict === "not_verified" && item.inPreview && onOpenPreview && (
          <CardSmallButton className="mt-2.5" onClick={onOpenPreview}>
            Open preview
          </CardSmallButton>
        )}
      </span>
      <span className={cn("mt-0.5 flex-none text-label", met ? "text-fg-subtle" : "font-semibold")}>
        {VERDICT_LABEL[item.verdict]}
      </span>
    </li>
  );
}
