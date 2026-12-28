import type { AccountLocalTask } from "@sigo/bots/headless";
import { Search } from "lucide-react";

import type { ApprovalThing } from "../../inbox/approval-card.tsx";
import { placeOf, type PageInFront } from "../navigation/page-in-front.ts";
import { BotsList, type AccountBotList } from "./bots-list.tsx";
import { iconButtonClass } from "./sidebar-row.ts";
import type { AccountComputers } from "./spaces.tsx";
import { TerminalsList } from "./terminals-list.tsx";
import { WorkspacesList } from "./workspaces-list.tsx";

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

/** The list of the Place in front, with Search above it (decision 0227). */
export function ShellLists({
  computers,
  bots,
  inFront,
  onSearch,
  onOpenTask,
  onOpenApproval,
}: {
  computers: AccountComputers;
  bots: AccountBotList;
  inFront: PageInFront;
  onSearch: () => void;
  onOpenTask: (task: AccountLocalTask) => void;
  onOpenApproval: (thing: ApprovalThing) => void;
}) {
  const place = placeOf(inFront);
  const computer = inFront.kind === "computer" ? inFront : undefined;
  return (
    <>
      <div data-slot="shell-left-anchor" className="workbench-sidebar-head">
        <SearchButton onSearch={onSearch} />
      </div>
      {place === "bots" && (
        <BotsList
          list={bots}
          selected={
            computer?.bot
              ? { environmentId: computer.environmentId, botId: computer.bot }
              : undefined
          }
          onOpenTask={onOpenTask}
        />
      )}
      {/* Mounted in every Place: it keeps the Spaces of the open computers current. */}
      <div
        hidden={place !== "terminals"}
        className="flex min-h-0 flex-1 flex-col [[hidden]]:hidden"
      >
        <TerminalsList computers={computers} inFront={computer} onOpenApproval={onOpenApproval} />
      </div>
      {place === "workspaces" && <WorkspacesList inFront={inFront} />}
    </>
  );
}
