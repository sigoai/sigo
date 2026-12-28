import type { TerminalReference } from "@sigo/terminals/contract";
import { MonitorSmartphone, ShieldQuestion } from "lucide-react";
import { useId, useState } from "react";

import { cn, RailScrollArea, StatusDot } from "../../../ui/index.ts";
import { useKnownPlaces } from "../../environment/known-places.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import type { ApprovalThing } from "../../inbox/approval-card.tsx";
import { elapsed } from "../../inbox/elapsed.ts";
import { AgentRows, AwayComputerRows, InboxGroup, rowKey } from "../../inbox/inbox-rows.tsx";
import type { InboxListGroup } from "../../inbox/inbox-view.ts";
import { ListHead, ListSays } from "./list-head.tsx";
import { secondLineClass, twoLineRowClass } from "./sidebar-row.ts";

/** A new device or an operation. Its card opens over the page (rule A18). */
function ApprovalRow({
  thing,
  computer,
  now,
  onOpen,
}: {
  thing: ApprovalThing;
  computer: string;
  now: number;
  onOpen: () => void;
}) {
  const device = thing.kind === "device";
  const Icon = device ? MonitorSmartphone : ShieldQuestion;
  const title = device ? (thing.request.name ?? "New device") : thing.approval.agent;
  const line = device ? `Asks to open ${computer}` : thing.approval.action;
  return (
    <button
      type="button"
      data-slot="inbox-request"
      aria-haspopup="dialog"
      title={`${title}\n${line}`}
      onClick={onOpen}
      className={cn(twoLineRowClass, "cursor-pointer border-0 bg-transparent")}
    >
      <Icon aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-fg">{title}</span>
        <span className={cn(secondLineClass, "text-fg-muted")}>{line}</span>
      </span>
      <span className="flex-none text-label text-fg-subtle tabular-nums">
        {elapsed(thing.since, now)}
      </span>
      <StatusDot status="attention" />
    </button>
  );
}

/** Groups that are there while they are empty too, so nothing moves when the first agent comes. */
const ALWAYS: ReadonlySet<InboxListGroup> = new Set(["attention", "active", "done", "idle"]);
const FOLDED_AT_FIRST: ReadonlySet<InboxListGroup> = new Set(["idle", "snoozed"]);

/**
 * Who works in the terminals of every computer that trusts this browser, by state. What a Bot works on is with the
 * Bot, so its computer leaves that out of the Inbox; a terminal lent to a Bot stays here.
 */
export function Agents({
  service,
  readable,
  current,
  onOpenApproval,
}: {
  service: URL;
  /** Computers whose saved places may be read. */
  readable: readonly string[];
  /** The terminal in front. */
  current: TerminalReference | undefined;
  onOpenApproval: (thing: ApprovalThing) => void;
}) {
  const head = useId();
  const { view, waiting, now } = useAccountInbox();
  const [folds, setFolds] = useState<ReadonlyMap<InboxListGroup, boolean>>(new Map());
  const spaces = new Map(
    useKnownPlaces(service, readable).flatMap(({ environmentId, spaces: placed }) =>
      placed.flatMap(({ coreId, name, terminals }) =>
        [...terminals].map((terminalId) => [rowKey({ environmentId, coreId, terminalId }), name]),
      ),
    ),
  );
  const approvals = waiting.filter(
    (thing) => thing.kind === "device" || thing.kind === "operation",
  );
  const currentKey = current && rowKey(current);
  const agents = view.groups.reduce((sum, { rows }) => sum + rows.length, 0);
  const nobody = agents === 0 && approvals.length === 0;

  return (
    <section
      aria-labelledby={head}
      data-slot="agents-list"
      className="flex min-h-2/5 flex-1 flex-col"
    >
      <ListHead id={head} title="Agents" count={agents} />
      <RailScrollArea className="-mr-2.5" contentClassName="flex flex-col gap-1">
        {nobody && view.away.length === 0 && (
          <ListSays>
            {view.loading ? "Checking your computers…" : "Whoever works in your Spaces."}
          </ListSays>
        )}
        {view.groups.map(({ group, rows }) => {
          const requests = group === "attention" ? approvals : [];
          const count = rows.length + requests.length;
          if (count === 0 && (nobody || !ALWAYS.has(group))) return null;
          const inFront = rows.some(({ entry }) => rowKey(entry.reference) === currentKey);
          const open = folds.get(group) ?? (inFront || !FOLDED_AT_FIRST.has(group));
          return (
            <InboxGroup
              key={group}
              group={group}
              count={count}
              open={open}
              onToggle={() => setFolds((before) => new Map(before).set(group, !open))}
            >
              {requests.map((thing) => (
                <ApprovalRow
                  key={thing.key}
                  thing={thing}
                  computer={
                    (thing.kind === "device" && view.computerNames.get(thing.environmentId)) ||
                    "this computer"
                  }
                  now={now}
                  onOpen={() => onOpenApproval(thing)}
                />
              ))}
              {rows.map((row) => (
                <AgentRows
                  key={rowKey(row.entry.reference)}
                  row={row}
                  computer={view.computerNames.get(row.entry.reference.environmentId)}
                  space={spaces.get(rowKey(row.entry.reference))}
                  current={currentKey}
                />
              ))}
            </InboxGroup>
          );
        })}
        {view.away.map((away) => (
          <AwayComputerRows key={away.id} away={away} />
        ))}
      </RailScrollArea>
    </section>
  );
}
