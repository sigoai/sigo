import { tailOf, type AgentTail } from "@sigo/commands/agent-groups";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { Link } from "@tanstack/react-router";
import { Laptop, Plus, Search } from "lucide-react";
import { useState } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SplitSidebar,
  type SplitSidebarSection,
} from "../../../ui/index.ts";
import { useKnownPlaces } from "../../environment/known-places.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import { rowKey } from "../../inbox/inbox-rows.tsx";
import { useSettingsLink } from "../../settings/use-settings-link.ts";
import { useProjectSection } from "../../workspaces/project-section.tsx";
import type { ShellLocalTasks } from "../use-shell-local-tasks.tsx";
import { AccountRow } from "./account-row.tsx";
import { sidebarAgents } from "./agents.ts";
import { ComputerBranch, type PlaceInFront } from "./computer-branch.tsx";
import { ComputerFilter, type useComputerFilter } from "./computer-filter.tsx";
import { useAgentsSection } from "./inbox-section.tsx";
import { iconButtonClass, spaceRowClass } from "./sidebar-row.ts";
import { useSpaceMenu } from "./space-actions.tsx";

/** What the page beside the sidebar shows. */
export type PageInFront =
  | { readonly kind: "home" | "workspaces" | "explainers" }
  | ({ readonly kind: "computer"; readonly environmentId: string } & PlaceInFront);

export function SearchButton({ onSearch }: { onSearch: () => void }) {
  return (
    <button
      type="button"
      aria-label="Search"
      title="Search"
      onClick={onSearch}
      className={iconButtonClass}
    >
      <Search aria-hidden="true" className="size-4" />
    </button>
  );
}

/** Places above, what needs you below, the account at the bottom (rule M3, DeskShell board). */
export function Sidebar({
  accountId,
  service,
  computers,
  onRetryComputers,
  filter,
  visited,
  trusted,
  inFront,
  botsSection,
  localTasks,
  onSearch,
}: {
  accountId: string;
  service: URL;
  /** Undefined until the account's list arrives. */
  computers: AccountEnvironments["environments"] | undefined;
  /** Set while the list could not be loaded. */
  onRetryComputers: (() => void) | undefined;
  filter: ReturnType<typeof useComputerFilter>;
  visited: readonly string[];
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[];
  inFront: PageInFront;
  botsSection: SplitSidebarSection | undefined;
  localTasks: ShellLocalTasks;
  onSearch: () => void;
}) {
  const projects = useProjectSection(accountId, spaceRowClass);
  const { shown } = filter;
  const settings = useSettingsLink("devices");
  const { view, inboxes, keyRead, keyed } = useAccountInbox();
  const places = useKnownPlaces(
    service,
    inboxes
      .filter(({ computer, connected }) => computer.online && connected)
      .map(({ computer }) => computer.id),
  );
  const spaceMenu = useSpaceMenu(
    places,
    shown?.id ?? (inFront.kind === "computer" ? inFront.environmentId : places[0]?.environmentId),
  );
  const firstUse = keyRead === "ready" && keyed.length === 0 && trusted.length === 0;
  const agents = sidebarAgents(view, places);
  const needs = new Map<string, number>();
  const tails = new Map<string, AgentTail>();
  function count(id: string) {
    needs.set(id, (needs.get(id) ?? 0) + 1);
  }
  for (const { reference } of view.waiting) count(reference.environmentId);
  for (const { terminal, state } of view.approvals) {
    if (state === "pending") count(terminal.environmentId);
  }
  for (const task of localTasks.tasks) count(task.environmentId);
  for (const { id } of computers ?? []) {
    const tail = tailOf(agents.filter(({ entry }) => entry.reference.environmentId === id));
    const working = tail?.working ?? 0;
    if (needs.has(id) || working > 0) tails.set(id, { needs: needs.get(id) ?? 0, working });
  }
  const terminal = inFront.kind === "computer" ? inFront.terminal : undefined;
  const section = useAgentsSection(
    agents,
    inFront.kind === "computer" && terminal
      ? rowKey({ environmentId: inFront.environmentId, ...terminal })
      : undefined,
    localTasks,
    shown?.id,
    places,
  );
  return (
    <>
      <div data-slot="shell-left-anchor" className="workbench-sidebar-head">
        <SearchButton onSearch={onSearch} />
      </div>
      <SplitSidebar
        aria-label="Bots, Spaces and agents"
        leading={botsSection}
        middle={projects}
        top={{
          slot: "sidebar-spaces",
          title: "Spaces",
          action: (
            <>
              {!firstUse && (
                <ComputerFilter computers={computers ?? []} filter={filter} needs={needs} />
              )}
              {trusted.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className={cn(iconButtonClass, "size-6")}
                      aria-label="New Space or computer"
                      title="New Space or computer"
                    >
                      <Plus aria-hidden="true" className="size-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {spaceMenu}
                    <DropdownMenuItem asChild>
                      <Link {...settings} className="no-underline!">
                        <Laptop aria-hidden="true" />
                        New computer…
                      </Link>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          ),
          content: (
            <ComputerList
              service={service}
              computers={shown ? [shown] : computers}
              onFilter={
                (computers?.length ?? 0) > 1 ? (id) => filter.choose(shown ? "" : id) : undefined
              }
              onRetry={onRetryComputers}
              tails={tails}
              visited={visited}
              trusted={trusted}
              inFront={inFront}
            />
          ),
        }}
        bottom={section}
      />
      <AccountRow
        service={service}
        inFront={inFront.kind === "workspaces" ? inFront.kind : undefined}
      />
    </>
  );
}

function ComputerList({
  service,
  computers,
  onFilter,
  onRetry,
  tails,
  visited,
  trusted,
  inFront,
}: {
  service: URL;
  computers: AccountEnvironments["environments"] | undefined;
  onRetry: (() => void) | undefined;
  onFilter: ((id: string) => void) | undefined;
  tails: ReadonlyMap<string, AgentTail>;
  visited: readonly string[];
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[];
  inFront: PageInFront;
}) {
  /** What the person folded or unfolded; it wins over the default. */
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  if (!computers)
    return onRetry ? (
      <div role="alert" className="flex items-center gap-2 px-2 py-1 text-label text-fg-subtle">
        <span className="min-w-0 flex-1">Could not load your computers</span>
        <Button type="button" variant="secondary" size="small" onClick={onRetry}>
          Try again
        </Button>
      </div>
    ) : null;
  if (computers.length === 0)
    return <p className="m-0 px-2 py-1 text-label text-fg-subtle">The folders you work in.</p>;
  return (
    <div className="flex flex-col gap-px">
      {computers
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((computer) => {
          const { id } = computer;
          const current = inFront.kind === "computer" && inFront.environmentId === id;
          const cloud = computer.origin?.kind === "cloud";
          // Reading an untrusted computer waits until the person opens it.
          const readable = current || trusted.includes(id);
          const open = readable && (computers.length === 1 || (folds.get(id) ?? current));
          return (
            <ComputerBranch
              key={id}
              service={service}
              computer={computer}
              onFilter={onFilter && (() => onFilter(id))}
              shownAlone={computers.length === 1}
              cloud={cloud}
              followed={cloud ? current : readable || visited.includes(id)}
              tail={tails.get(id)}
              open={open}
              inFront={current ? inFront : undefined}
              onToggle={
                readable && computers.length > 1
                  ? () => setFolds((current) => new Map(current).set(id, !open))
                  : undefined
              }
            />
          );
        })}
    </div>
  );
}
