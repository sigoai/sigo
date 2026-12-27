import { Plus, Search, X } from "lucide-react";
import type { ReactNode } from "react";

import { Button, Input } from "../../ui/index.ts";

interface WorkspaceLabelSettingsToolbarProps {
  readonly filter: string;
  readonly tabs: ReactNode;
  readonly active: boolean;
  readonly onFilterChange: (filter: string) => void;
  readonly canCreateGroup: boolean;
  readonly canCreateLabel: boolean;
  readonly onCreateGroup: () => void;
  readonly onCreateLabel: () => void;
}

export function WorkspaceLabelSettingsToolbar({
  filter,
  tabs,
  active,
  onFilterChange,
  canCreateGroup,
  canCreateLabel,
  onCreateGroup,
  onCreateLabel,
}: WorkspaceLabelSettingsToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {tabs}
      <div className="relative max-w-44 min-w-32 flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-fg-subtle"
        />
        <Input
          type="search"
          aria-label="Filter labels"
          placeholder="Filter labels"
          value={filter}
          className="h-7 rounded-capsule bg-fill-regular pr-7 pl-8 text-label ring-0 [&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => onFilterChange(event.currentTarget.value)}
        />
        {filter && (
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Clear filter"
            className="absolute top-1 right-1 size-5 rounded-capsule"
            onClick={() => onFilterChange("")}
          >
            <X aria-hidden="true" className="size-3" />
          </Button>
        )}
      </div>
      {active && (
        <>
          <Button
            type="button"
            variant="secondary"
            size="small"
            onClick={onCreateGroup}
            disabled={!canCreateGroup}
          >
            New group
          </Button>
          <Button
            type="button"
            variant="primary"
            size="small"
            onClick={onCreateLabel}
            disabled={!canCreateLabel}
          >
            <Plus aria-hidden="true" className="size-3" /> New label
          </Button>
        </>
      )}
    </div>
  );
}
