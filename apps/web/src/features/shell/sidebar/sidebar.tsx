import type { AccountEnvironments } from "@sigo/relay/contract";
import { Link } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useState } from "react";

import { Button, SplitSidebar, type SplitSidebarSection } from "../../../ui/index.ts";
import { SigoMark } from "../../account/brand-icons.tsx";
import { useCloudUsage } from "../../cloud/cloud-api.ts";
import { rowKey } from "../../inbox/inbox-rows.tsx";
import { webWorkbenchClosed } from "../../web-workbench-closed/web-workbench-closed.ts";
import { AccountRow } from "./account-row.tsx";
import { ComputerBranch, type PlaceInFront } from "./computer-branch.tsx";
import { useInboxSection } from "./inbox-section.tsx";
import { iconButtonClass, ownPageOnly } from "./sidebar-row.ts";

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
  service,
  computers,
  onRetryComputers,
  visited,
  trusted,
  inFront,
  botsSection,
  onSearch,
}: {
  service: URL;
  /** Undefined until the account's list arrives. */
  computers: AccountEnvironments["environments"] | undefined;
  /** Set while the list could not be loaded. */
  onRetryComputers: (() => void) | undefined;
  /** Computers that the person opened since this page was loaded. */
  visited: readonly string[];
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[];
  inFront: PageInFront;
  botsSection: SplitSidebarSection | undefined;
  onSearch: () => void;
}) {
  const terminal = inFront.kind === "computer" ? inFront.terminal : undefined;
  const inbox = useInboxSection(
    inFront.kind === "computer" && terminal
      ? rowKey({ environmentId: inFront.environmentId, ...terminal })
      : undefined,
  );
  const closed = webWorkbenchClosed();
  return (
    <>
      <div data-slot="shell-left-anchor" className="workbench-sidebar-head">
        <Link
          to="/"
          search={{}}
          aria-label="My computers"
          title="My computers"
          activeOptions={ownPageOnly}
          aria-current={inFront.kind === "home" ? "page" : undefined}
          className={iconButtonClass}
        >
          <SigoMark />
        </Link>
        <SearchButton onSearch={onSearch} />
      </div>
      <SplitSidebar
        aria-label={closed ? "Bots and Inbox" : "Bots, Spaces and Inbox"}
        leading={botsSection}
        top={
          closed
            ? undefined
            : {
                slot: "sidebar-spaces",
                title: "Spaces",
                content: (
                  <ComputerList
                    service={service}
                    computers={computers}
                    onRetry={onRetryComputers}
                    visited={visited}
                    trusted={trusted}
                    inFront={inFront}
                  />
                ),
              }
        }
        bottom={inbox}
      />
      <AccountRow
        service={service}
        inFront={
          inFront.kind === "workspaces" || inFront.kind === "explainers" ? inFront.kind : undefined
        }
      />
    </>
  );
}

function ComputerList({
  service,
  computers,
  onRetry,
  visited,
  trusted,
  inFront,
}: {
  service: URL;
  computers: AccountEnvironments["environments"] | undefined;
  onRetry: (() => void) | undefined;
  visited: readonly string[];
  /** Computers that this browser may read without asking them. */
  trusted: readonly string[];
  inFront: PageInFront;
}) {
  /** What the person folded or unfolded; it wins over the default. */
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const cloud = new Set(useCloudUsage().data?.environments.map((item) => item.environmentId));
  if (!computers)
    return onRetry ? (
      <div role="alert" className="flex items-center gap-2 px-2 py-1 text-caption text-fg-subtle">
        <span className="min-w-0 flex-1">Could not load your computers</span>
        <Button type="button" variant="secondary" size="small" onClick={onRetry}>
          Try again
        </Button>
      </div>
    ) : null;
  if (computers.length === 0)
    return <p className="m-0 px-2 py-1 text-caption text-fg-subtle">No computers linked yet</p>;
  return (
    <div className="flex flex-col gap-1">
      {computers
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((computer) => {
          const { id } = computer;
          const opened = visited.includes(id);
          // Reading an untrusted computer waits until the person opens it.
          const readable = opened || trusted.includes(id);
          const open = readable && (folds.get(id) ?? (opened || computers.length === 1));
          return (
            <ComputerBranch
              key={id}
              service={service}
              computer={computer}
              cloud={cloud.has(id)}
              followed={opened || open}
              open={open}
              inFront={
                inFront.kind === "computer" && inFront.environmentId === id ? inFront : undefined
              }
              onToggle={
                readable ? () => setFolds((current) => new Map(current).set(id, !open)) : undefined
              }
            />
          );
        })}
    </div>
  );
}
