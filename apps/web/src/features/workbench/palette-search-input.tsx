import { scopeLabel, scopePlaceholder } from "@sigo/commands";
import { ChevronDown } from "lucide-react";
import type { RefObject } from "react";

import {
  Button,
  CommandInput,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { Computer } from "./computers.ts";
import { ScopeChip } from "./palette-results.tsx";
import type { usePaletteSearch } from "./use-palette-search.ts";

export const searchPrompt = "Search or run a command";

export function PaletteSearchInput({
  inputRef,
  search,
  onQueryChange,
  containerTitle,
  computerScope,
  onExpandChange,
  focusSearch,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  search: ReturnType<typeof usePaletteSearch>;
  onQueryChange: () => void;
  containerTitle: string;
  computerScope:
    | { sidebarComputer: Computer | undefined; searchComputer: Computer | undefined }
    | undefined;
  onExpandChange: (expanded: boolean) => void;
  focusSearch: () => void;
}) {
  const { scope } = search;
  return (
    <CommandInput
      ref={inputRef}
      value={search.query}
      onValueChange={(next) => {
        onQueryChange();
        search.changeQuery(next);
      }}
      placeholder={scope ? scopePlaceholder(scope, containerTitle) : searchPrompt}
      aria-label={searchPrompt}
      autoFocus
      leading={
        scope && (
          <ScopeChip
            label={scopeLabel(scope, containerTitle)}
            inside={scope.kind === "inside"}
            onRemove={() => {
              search.back();
              inputRef.current?.focus();
            }}
          />
        )
      }
      trailing={
        computerScope && (
          <PaletteComputerScope
            {...computerScope}
            onExpandChange={(expanded) => {
              onExpandChange(expanded);
              search.showActions("");
            }}
            focusSearch={focusSearch}
          />
        )
      }
    />
  );
}

function PaletteComputerScope({
  sidebarComputer,
  searchComputer,
  onExpandChange,
  focusSearch,
}: {
  sidebarComputer: Computer | undefined;
  searchComputer: Computer | undefined;
  onExpandChange: (expanded: boolean) => void;
  focusSearch: () => void;
}) {
  if (!sidebarComputer) {
    return <span className="shrink-0 text-caption text-fg-subtle">All computers</span>;
  }
  const computerLabel = sidebarComputer.local ? "This computer" : sidebarComputer.name;
  const activeLabel = searchComputer ? computerLabel : "All computers";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="small"
          className="max-w-36 shrink-0 text-fg-subtle"
          aria-label={`Search scope: ${activeLabel}`}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <span className="truncate">{activeLabel}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusSearch();
        }}
      >
        <DropdownMenuRadioGroup
          value={searchComputer ? "sidebar" : "all"}
          onValueChange={(value) => onExpandChange(value === "all")}
        >
          <DropdownMenuRadioItem value="sidebar">{computerLabel}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="all">All computers</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
