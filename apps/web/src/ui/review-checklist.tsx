import {
  checklistView,
  HIDE_COMMAND,
  NO_CHECKLIST,
  SHOW_COMMAND,
  VERDICT_LABEL,
  verdictBasis,
  type ChecklistItemView,
} from "@sigo/bots/contract";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { VerdictMark } from "./decision-card-marks.tsx";
import { CardSmallButton } from "./decision-card-parts.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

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
  const { shown, folded } = checklistView(items);
  return (
    <>
      <ul aria-label="What you asked for" className="m-0 mt-2 flex list-none flex-col p-0">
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
  const [open, setOpen] = useState(false);
  const basis = (
    <span className="text-body leading-5 wrap-anywhere text-fg-muted">{verdictBasis(item)}</span>
  );
  if (item.verdict === "met")
    return (
      <li className="flex flex-col">
        {/* What proves it is one press away. */}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((shown) => !shown)}
          className={cn(
            "-mx-2 flex cursor-pointer items-start gap-2.5 rounded-row border-0 bg-transparent px-2 py-1.5 text-left text-body-lg leading-5.25 text-inherit hover:bg-fill-regular",
            ROW_FOCUS,
          )}
        >
          <VerdictMark verdict="met" className="mt-px size-4.5" />
          <span className="sr-only">{VERDICT_LABEL.met}: </span>
          <span className="min-w-0 flex-1 wrap-anywhere">{item.text}</span>
        </button>
        {open && (
          <span className="flex flex-col pb-1.5 pl-7">
            {basis}
            <WholeCommand item={item} />
          </span>
        )}
      </li>
    );
  return (
    <li className="flex items-start gap-2.5 py-1.5 text-body-lg leading-5.25">
      <VerdictMark verdict={item.verdict} className="mt-px size-4.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold wrap-anywhere">
          <span className="sr-only">{VERDICT_LABEL[item.verdict]}: </span>
          {item.text}
        </span>
        {basis}
        <WholeCommand item={item} />
      </span>
      {item.verdict === "not_verified" && item.inPreview && onOpenPreview && (
        <CardSmallButton
          className="self-center"
          aria-label={`Try it: ${item.text}`}
          onClick={onOpenPreview}
        >
          Try it
        </CardSmallButton>
      )}
    </li>
  );
}

/** Only the start of a long command stands in the card. */
function WholeCommand({ item }: { readonly item: ChecklistItemView }) {
  const [whole, setWhole] = useState(false);
  if (item.verdict === "not_verified" || !item.wholeCommand) return null;
  return (
    <>
      {whole && (
        <pre
          {...thinScrollPointer}
          className="thin-scroll m-0 mt-2 max-h-70 overflow-auto rounded-row bg-fill-faint px-3 py-2.5 font-mono text-label wrap-anywhere whitespace-pre-wrap text-fg"
        >
          {item.wholeCommand}
        </pre>
      )}
      <CardSmallButton
        className="mt-2"
        aria-expanded={whole}
        onClick={() => setWhole((shown) => !shown)}
      >
        {whole ? HIDE_COMMAND : SHOW_COMMAND}
      </CardSmallButton>
    </>
  );
}
