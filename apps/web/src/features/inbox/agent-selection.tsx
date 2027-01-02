import { TerminalDirectoryService } from "@sigo/daemon-protocol";
import { Trash2, X } from "lucide-react";
import { createContext, use, useState, type MouseEvent } from "react";

import { Button, toast } from "../../ui/index.ts";
import { desktopPlatform } from "../keyboard/desktop-shortcuts.ts";
import type { SidebarAgent } from "../shell/sidebar/agents.ts";
import { CloseDialog } from "../workbench/close-dialog.tsx";
import { useAccountInbox } from "./account-inbox.ts";

/** Only agents in view may be selected (decision 0184). A range starts at the last click. */
export function useAgentSelection(shown: readonly SidebarAgent[], current: string | undefined) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string>();
  const selected = shown.filter(({ key }) => picked.has(key));
  if (picked.size !== selected.length) setPicked(new Set(selected.map(({ key }) => key)));

  function clear() {
    setPicked(new Set());
  }

  function press(key: string, event: MouseEvent) {
    const platform =
      desktopPlatform(navigator.userAgent) === "macos" ? event.metaKey : event.ctrlKey;
    if (!platform && !event.shiftKey) {
      clear();
      setAnchor(key);
      return false;
    }
    event.preventDefault();
    // A modified click keeps a narrow sidebar open.
    event.stopPropagation();
    if (event.shiftKey) {
      const at = shown.findIndex((agent) => agent.key === key);
      const start = shown.findIndex((agent) => agent.key === anchor);
      const front = shown.findIndex((agent) => agent.key === current);
      const from = start >= 0 ? start : front >= 0 ? front : at;
      const range = shown.slice(Math.min(from, at), Math.max(from, at) + 1);
      setPicked(new Set(range.map((agent) => agent.key)));
    } else {
      const next = new Set(picked);
      if (!next.delete(key)) next.add(key);
      setPicked(next);
      setAnchor(key);
    }
    return true;
  }

  function openMenu(key: string, open: boolean) {
    if (open && !picked.has(key)) clear();
  }
  return { selected, press, clear, openMenu, has: (key: string) => picked.has(key) };
}

export type AgentSelection = ReturnType<typeof useAgentSelection>;

export const AgentSelectionContext = createContext<{
  selection: AgentSelection;
  remove: (agents: readonly SidebarAgent[]) => void;
  rename: (agent: SidebarAgent, name: string) => void;
} | null>(null);

export function useSelection() {
  const value = use(AgentSelectionContext);
  if (!value) throw new Error("Agent selection needs a sidebar.");
  return value;
}

export function SelectionBar({
  selection: { selected, clear },
  onDelete,
}: {
  selection: AgentSelection;
  onDelete: () => void;
}) {
  if (!selected.length) return null;
  return (
    <div
      role="toolbar"
      aria-label="Selected agents"
      className="sticky bottom-2 z-1 mx-2 mt-auto flex h-10 items-center gap-0.5 rounded-capsule border border-line-overlay bg-surface-popover pr-1.5 pl-3.5 text-body text-fg-on-popover shadow-overlay"
    >
      <span aria-live="polite" className="min-w-0 flex-1 truncate font-semibold tabular-nums">
        {selected.length} selected
      </span>
      <Button variant="ghost" size="small" className="text-danger" onClick={onDelete}>
        <Trash2 aria-hidden="true" className="size-3.5" />
        Delete…
      </Button>
      <Button variant="ghost" size="small" iconOnly aria-label="Clear selection" onClick={clear}>
        <X aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}

/** Delete only the terminals that the person confirmed, on their own computers. */
export function DeleteAgents({
  agents,
  onClose,
}: {
  agents: readonly SidebarAgent[];
  onClose: () => void;
}) {
  const { clientFor, inboxes } = useAccountInbox();
  const [busy, setBusy] = useState(false);
  const count = agents.length;
  const working = agents.filter(({ state }) => state === "working").length;
  const one = count === 1;
  const name = one ? agents[0]?.entry.title || "the agent" : `${count} agents`;
  const warning =
    working === 0
      ? ""
      : one
        ? "It is still working. "
        : `${working} of them ${working === 1 ? "is" : "are"} still working. `;
  function remove() {
    if (busy) return;
    setBusy(true);
    void Promise.allSettled(
      agents.map(async ({ entry: { reference } }) => {
        const { environmentId } = reference;
        if (
          !inboxes.some(
            ({ computer, connected }) =>
              computer.id === environmentId && computer.online && connected,
          )
        )
          throw new Error("Computer offline");
        await clientFor(environmentId).connectedRpc.unary(
          TerminalDirectoryService.method.endTerminal,
          { reference },
          { deadlineMs: 10_000 },
        );
      }),
    ).then((results) => {
      const failed = results.filter(({ status }) => status === "rejected").length;
      if (failed)
        toast.error(
          `Could not confirm deletion of ${failed} ${failed === 1 ? "agent" : "agents"}. Check the list before trying again.`,
        );
      onClose();
    });
  }
  return (
    <CloseDialog
      title={`Delete ${name}?`}
      action={one ? "Delete agent" : `Delete ${name}`}
      busy={busy}
      question={
        warning +
        (one
          ? "What it shows is lost, and the files it changed stay."
          : "What they show is lost, and the files they changed stay.")
      }
      onAnswer={(yes) => (yes ? remove() : onClose())}
    />
  );
}
