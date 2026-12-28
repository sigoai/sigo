import { useId } from "react";

import { RailScrollArea } from "../../../ui/index.ts";
import type { ApprovalThing } from "../../inbox/approval-card.tsx";
import type { ComputerInFront } from "../navigation/page-in-front.ts";
import { Agents } from "./agents.tsx";
import { ListHead } from "./list-head.tsx";
import { Spaces, type AccountComputers } from "./spaces.tsx";

/** Spaces above, who works in them below; each scrolls by itself (DeskShell board, rule M3). */
export function TerminalsList({
  computers,
  inFront,
  onOpenApproval,
}: {
  computers: AccountComputers;
  /** What the page shows of a computer; undefined on another page. */
  inFront: ComputerInFront | undefined;
  onOpenApproval: (thing: ApprovalThing) => void;
}) {
  const head = useId();
  const { service, trusted, visited } = computers;
  return (
    <div
      data-slot="terminals-list"
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-2.5 pb-2.5"
    >
      <section
        aria-labelledby={head}
        data-slot="spaces-list"
        className="flex max-h-3/5 min-h-0 flex-none flex-col"
      >
        <ListHead id={head} title="Spaces" />
        <RailScrollArea className="-mr-2.5">
          <Spaces {...computers} inFront={inFront} />
        </RailScrollArea>
      </section>
      <Agents
        service={service}
        readable={[...new Set([...visited, ...trusted])]}
        current={inFront?.terminal && { environmentId: inFront.environmentId, ...inFront.terminal }}
        onOpenApproval={onOpenApproval}
      />
    </div>
  );
}
