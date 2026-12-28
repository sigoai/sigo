import { Link } from "@tanstack/react-router";
import { MonitorSmartphone, ShieldQuestion } from "lucide-react";
import { useState, type ReactNode } from "react";

import { BotAvatar, cn, type SplitSidebarSection } from "../../../ui/index.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import { AgentRows, AwayComputerRows, InboxGroup, rowKey } from "../../inbox/inbox-rows.tsx";
import type { InboxListGroup } from "../../inbox/inbox-view.ts";
import {
  useAccountWorkspaceInbox,
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouRows,
} from "../../workspaces/workspace-inbox-items.tsx";
import type { RevealedRequest } from "../use-next-waiting.ts";
import type { ShellLocalTasks } from "../use-shell-local-tasks.tsx";
import { spaceRowClass } from "./sidebar-row.ts";

/** A request that is answered on the first page. */
function RequestRow({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <Link to="/" search={{}} data-slot="inbox-request" title={title} className={spaceRowClass}>
      <span className="flex flex-none text-status-attention">{icon}</span>
      <span className="min-w-0 flex-1 truncate font-medium text-fg">{title}</span>
    </Link>
  );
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
      {bot && (
        <BotAvatar
          seed={bot.avatar.seed}
          tone={bot.avatar.tone}
          size="xs"
          aria-hidden="true"
          className="flex-none"
        />
      )}
      <span className="min-w-0 flex-1 truncate font-medium text-fg">{title}</span>
      <span className="max-w-20 flex-none truncate text-label text-fg-subtle">
        {bot?.name ?? "You"}
      </span>
    </button>
  );
}

/**
 * The lower list of the sidebar: agents of every computer that trusts this browser, what operations
 * and devices ask, and what Workspaces ask.
 */
export function useInboxSection(
  /** Terminal of the page in front. */
  current: string | undefined,
  localTasks: ShellLocalTasks,
  /** The request of a Workspace that `Next that needs you` led to: its group unfolds. */
  revealed: RevealedRequest | undefined,
): SplitSidebarSection {
  const { view, devices, waiting, now } = useAccountInbox();
  const { api, items, notifications } = useAccountWorkspaceInbox(true);
  const [closed, setClosed] = useState<ReadonlySet<InboxListGroup>>(
    () => new Set<InboxListGroup>(["snoozed", "idle"]),
  );
  const [seen, setSeen] = useState(revealed);
  if (revealed !== seen) {
    setSeen(revealed);
    setClosed((previous) => new Set([...previous].filter((group) => group !== "attention")));
  }
  const count = waiting.length;
  const operations = view.approvals.filter(({ state }) => state === "pending");
  const requests = devices.flatMap(({ environmentId, computer, requests: list }) =>
    list.map(({ deviceId, name }) => ({
      key: `${environmentId}:${deviceId}`,
      title: `${name ?? "New device"} asks to open ${computer}`,
    })),
  );
  const leading: Partial<Record<InboxListGroup, { count: number; rows: ReactNode }>> = {
    attention: {
      count: requests.length + operations.length + items.length + localTasks.tasks.length,
      rows: (
        <>
          {localTasks.tasks.map((task) => (
            <LocalTaskRow
              key={`${task.environmentId}:${task.taskId}`}
              task={task}
              onOpen={localTasks.onOpen}
            />
          ))}
          {requests.map(({ key, title }) => (
            <RequestRow key={key} icon={<MonitorSmartphone className="size-4" />} title={title} />
          ))}
          {operations.map(({ id, agent, action }) => (
            <RequestRow
              key={id}
              icon={<ShieldQuestion className="size-4" />}
              title={`${agent}: ${action}`}
            />
          ))}
          {api && items.length > 0 && (
            <WorkspaceInboxNeedsYouRows api={api} items={items} now={now} />
          )}
        </>
      ),
    },
    done: {
      count: notifications.length,
      rows: api && notifications.length > 0 && (
        <WorkspaceInboxDoneRows api={api} notifications={notifications} now={now} />
      ),
    },
  };
  const groups = view.groups.flatMap(({ group, rows }) => {
    const first = leading[group];
    const total = rows.length + (first?.count ?? 0);
    return total > 0 ? [{ group, rows, total, first: first?.rows }] : [];
  });

  function toggle(group: InboxListGroup) {
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  }

  return {
    slot: "sidebar-inbox",
    title: "Inbox",
    adornment:
      count > 0 ? (
        <span
          aria-label={count === 1 ? "1 item needs you" : `${count} items need you`}
          className="grid h-4.5 min-w-4.5 flex-none place-items-center rounded-capsule bg-status-attention px-1.25 text-caption font-semibold text-fg-on-accent"
        >
          {count}
        </span>
      ) : undefined,
    content:
      groups.length > 0 || view.away.length > 0 ? (
        <div className="flex flex-col gap-2">
          {groups.map(({ group, rows, total, first }) => (
            <InboxGroup
              key={group}
              group={group}
              count={total}
              open={!closed.has(group)}
              onToggle={() => toggle(group)}
            >
              {first}
              {rows.map((row) => (
                <AgentRows
                  key={rowKey(row.entry.reference)}
                  row={row}
                  computer={view.computerNames.get(row.entry.reference.environmentId)}
                  current={current}
                />
              ))}
            </InboxGroup>
          ))}
          {view.away.map((away) => (
            <AwayComputerRows key={away.id} away={away} />
          ))}
        </div>
      ) : (
        <p role="status" className="m-0 px-2 py-1 text-label text-fg-subtle">
          {view.loading ? "Checking your computers…" : "All caught up"}
        </p>
      ),
  };
}
