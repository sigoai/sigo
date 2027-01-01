import {
  AGENTS_LABEL,
  AGENT_STATE_WORDS,
  GROUP_BY,
  GROUP_BY_LABELS,
  NO_AGENTS_LABEL,
  agentSection,
  buildAgentGroups,
  groupRows,
  isGroupOpen,
  setAgentFold,
  type AgentFolds,
  type AgentSort,
} from "@sigo/commands/agent-groups";
import { terminalPaneNodes, type VersionedLayout } from "@sigo/layout/contract";
import type { OperationApproval } from "@sigo/terminals/contract";
import { CircleDot, Grip, ShieldQuestion } from "lucide-react";
import { useEffect, useState } from "react";

import {
  BotAvatar,
  cn,
  ContextMenuItem,
  ContextMenuSeparator,
  Dialog,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  type SplitSidebarSection,
} from "../../../ui/index.ts";
import { toast } from "../../../ui/index.ts";
import { OperationApprovalCard } from "../../../ui/operation-approval-card.tsx";
import type { KnownPlaces } from "../../environment/known-places.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import {
  AgentSelectionContext,
  DeleteAgents,
  SelectionBar,
  useAgentSelection,
} from "../../inbox/agent-selection.tsx";
import { AgentRows, AwayComputerRows, InboxGroup } from "../../inbox/inbox-rows.tsx";
import { layoutFailure } from "../../workbench/layout-failure.ts";
import { useCoreLayout } from "../../workbench/use-core-layout.ts";
import type { ShellLocalTasks } from "../use-shell-local-tasks.tsx";
import type { SidebarAgent } from "./agents.ts";
import { iconButtonClass, spaceRowClass } from "./sidebar-row.ts";

/** An agent alone takes the name of its tab. In a split it takes the name of its pane. */
function RenameAgent({
  agent,
  name,
  watched,
  onDone,
}: {
  agent: SidebarAgent;
  name: string;
  watched: VersionedLayout;
  onDone: () => void;
}) {
  const { clientFor } = useAccountInbox();
  const { environmentId, coreId, terminalId } = agent.entry.reference;
  const { layout, failed } = useCoreLayout(clientFor(environmentId), coreId, watched);
  useEffect(() => {
    if (!layout && !failed) return;
    onDone();
    for (const space of layout?.store.getState().layout.value?.spaces ?? []) {
      for (const tab of space.tabs) {
        const pane = [...terminalPaneNodes(tab.root)].find(
          ({ content }) => content.terminal === terminalId,
        );
        if (!pane || !layout) continue;
        const place = { spaceId: space.id, tabId: tab.id };
        const edit =
          tab.root === pane
            ? layout.rename(place, name)
            : layout.rename({ ...place, paneId: pane.id }, name);
        void edit.catch((error: unknown) => toast.error(layoutFailure(error)));
        return;
      }
    }
    toast.error("Could not rename this agent. Open its tab and try again.");
  }, [layout, failed, terminalId, name, onDone]);
  return null;
}

/** A Local Task that waits. Its card opens over the page. */
function LocalTaskRow({
  task,
  onOpen,
}: {
  task: ShellLocalTasks["tasks"][number];
  onOpen: ShellLocalTasks["onOpen"];
}) {
  const { bot, title } = task;
  return (
    <button
      type="button"
      data-slot="inbox-local-task"
      aria-haspopup="dialog"
      title={title}
      onClick={() => onOpen(task)}
      className={cn(spaceRowClass, "w-full cursor-pointer border-0 bg-transparent text-left")}
    >
      {bot && <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="xs" />}
      <span className="min-w-0 flex-1 truncate font-medium text-fg">{title}</span>
      <span className="max-w-20 flex-none truncate text-label text-fg-subtle">
        {bot?.name ?? "You"}
      </span>
    </button>
  );
}

function OperationRow({ approval }: { approval: OperationApproval }) {
  const { decide, view } = useAccountInbox();
  const [open, setOpen] = useState(false);
  const { agent, action } = approval;
  const title = `${agent}: ${action}`;
  const computer = view.computerNames.get(approval.terminal.environmentId);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button
        type="button"
        data-slot="inbox-request"
        aria-haspopup="dialog"
        title={title}
        onClick={() => setOpen(true)}
        className={cn(spaceRowClass, "w-full cursor-pointer border-0 bg-transparent text-left")}
      >
        <ShieldQuestion aria-hidden="true" className="size-4 flex-none text-status-attention" />
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{title}</span>
      </button>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Operation approval{computer && ` on ${computer}`}</DialogTitle>
        <OperationApprovalCard
          approval={approval}
          onDecision={(decision) => decide(approval, decision)}
        />
      </DialogContent>
    </Dialog>
  );
}

function GroupBy({
  sort,
  label,
  onSort,
}: {
  sort: AgentSort;
  label: string;
  onSort: (sort: AgentSort) => void;
}) {
  const Icon = sort === "space" ? Grip : CircleDot;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(iconButtonClass, "size-6")}
        >
          <Icon aria-hidden="true" className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{GROUP_BY}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sort}>
          <DropdownMenuRadioItem value="need" onSelect={() => onSort("need")}>
            <CircleDot aria-hidden="true" />
            {GROUP_BY_LABELS.need}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="space" onSelect={() => onSort("space")}>
            <Grip aria-hidden="true" />
            {GROUP_BY_LABELS.space}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Agents of connected computers, with requests that need an answer above the first agent. */
export function useAgentsSection(
  allAgents: readonly SidebarAgent[],
  current: string | undefined,
  localTasks: ShellLocalTasks,
  shownId: string | undefined,
  places: readonly KnownPlaces[],
): SplitSidebarSection {
  const { view, now, inboxes, mark } = useAccountInbox();
  const [folds, setFolds] = useState<AgentFolds>(() => ({
    folded: new Set(),
    unfolded: new Set(),
  }));
  const [sort, setSort] = useState<AgentSort>("need");
  const listed = (id: string) => !shownId || shownId === id;
  const agents = allAgents.filter(({ entry }) => listed(entry.reference.environmentId));
  const tasks = localTasks.tasks.filter(({ environmentId }) => listed(environmentId));
  const operations = view.approvals.filter(
    ({ state, terminal }) => state === "pending" && listed(terminal.environmentId),
  );
  const requests = tasks.length + operations.length;
  const groups = buildAgentGroups(agents, { sort, nowMs: now });
  const section = agentSection(groups, sort);
  const away = view.away.filter(({ id, rows }) => listed(id) && rows.length > 0);
  const allOffline = inboxes.length > 0 && inboxes.every(({ computer }) => !computer.online);
  const needs = groups.some(({ state }) => state === "needs");
  const extra =
    !needs && requests > 0
      ? [
          {
            key: "group:needs",
            label: AGENT_STATE_WORDS.needs,
            state: "needs" as const,
            count: 0,
            families: [],
            members: [],
            tail: null,
            withPlace: true,
          },
        ]
      : [];
  const sections = [...extra, ...groups];
  const shown = sections.flatMap((group) =>
    isGroupOpen(group, folds) ? groupRows(group, folds).filter(({ helper }) => !helper) : [],
  );
  const selection = useAgentSelection(shown, current);
  const [deleting, setDeleting] = useState<readonly SidebarAgent[]>();
  const [rename, setRename] = useState<{ agent: SidebarAgent; name: string }>();
  const target = rename?.agent.entry.reference;
  const watched =
    target &&
    places.find(({ environmentId }) => environmentId === target.environmentId)?.layouts?.[
      target.coreId
    ];

  function toggle(key: string, open: boolean) {
    setFolds((previous) => setAgentFold(previous, key, open));
  }

  return {
    slot: "sidebar-inbox",
    title: AGENTS_LABEL,
    adornment: section.count + requests > 0 && (
      <span className="font-normal text-fg-subtle tabular-nums">
        {section.count + requests} {section.note}
      </span>
    ),
    action: agents.length > 0 && (
      <GroupBy sort={sort} label={section.groupByLabel} onSort={setSort} />
    ),
    content:
      sections.length > 0 || away.length > 0 ? (
        <AgentSelectionContext
          value={{
            selection,
            remove: setDeleting,
            rename: (agent, name) => setRename({ agent, name }),
          }}
        >
          <div
            className="flex min-h-full flex-col gap-1"
            onKeyDown={(event) => {
              if (!selection.selected.length || event.defaultPrevented) return;
              if (event.key === "Escape") {
                event.preventDefault();
                selection.clear();
              }
              if (event.key === "Backspace" && event.metaKey && !event.altKey && !event.ctrlKey) {
                event.preventDefault();
                setDeleting(selection.selected);
              }
            }}
          >
            {sections.map((group) => {
              const open = isGroupOpen(group, folds);
              const first = group.state === "needs";
              const unread = group.members.filter(({ entry }) => !entry.mark.read);
              const canDelete = group.state === "done" || group.state === "idle";
              return (
                <InboxGroup
                  key={group.key}
                  label={group.label}
                  menu={
                    canDelete && group.members.length > 0 ? (
                      <>
                        <ContextMenuItem
                          disabled={!unread.length}
                          onSelect={() => unread.forEach(({ entry }) => mark(entry, "read"))}
                        >
                          Mark all as read
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem onSelect={() => setDeleting(group.members)}>
                          {group.members.length === 1
                            ? "Delete…"
                            : `Delete all ${group.members.length}…`}
                        </ContextMenuItem>
                      </>
                    ) : undefined
                  }
                  group={group.key}
                  count={group.count + (first ? requests : 0)}
                  tail={group.tail}
                  open={open}
                  onToggle={() => toggle(group.key, !open)}
                >
                  {first &&
                    tasks.map((task) => (
                      <LocalTaskRow
                        key={`${task.environmentId}:${task.taskId}`}
                        task={task}
                        onOpen={localTasks.onOpen}
                      />
                    ))}
                  {first &&
                    operations.map((approval) => (
                      <OperationRow
                        key={`${approval.terminal.environmentId}:${approval.id}`}
                        approval={approval}
                      />
                    ))}
                  <AgentRows
                    rows={groupRows(group, folds)}
                    current={current}
                    withPlace={group.withPlace}
                    onToggle={toggle}
                  />
                </InboxGroup>
              );
            })}
            {away.map((computer) => (
              <AwayComputerRows key={computer.id} away={computer} />
            ))}
            <SelectionBar selection={selection} onDelete={() => setDeleting(selection.selected)} />
            {deleting && <DeleteAgents agents={deleting} onClose={() => setDeleting(undefined)} />}
            {rename && watched && (
              <RenameAgent
                key={rename.agent.key}
                watched={watched}
                {...rename}
                onDone={() => setRename(undefined)}
              />
            )}
          </div>
        </AgentSelectionContext>
      ) : (
        <p role="status" className="m-0 px-2.25 pt-0.5 pb-1 text-label text-fg-subtle">
          {view.loading
            ? "Checking your computers..."
            : allOffline
              ? "They show again when a computer is online."
              : NO_AGENTS_LABEL}
        </p>
      ),
  };
}
