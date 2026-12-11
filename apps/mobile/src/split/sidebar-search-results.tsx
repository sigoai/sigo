import type { TerminalReference } from "@sigo/terminals/contract";
import type { ScrollViewProps } from "react-native";

import type { TerminalPlace } from "../terminal-link.ts";
import { EmptyState, FormScrollView, SettingsGroup, SettingsRow } from "../ui/index.ts";
import type { SidebarSearchResult } from "./sidebar-search.ts";

// Results overlaying Inbox / Spaces when sidebar search has input: one group for Terminals, one for Computers;
// tapping a terminal opens it in the right pane, tapping a computer opens it in Spaces. The phone Spaces tab reuses it
// for its navigation bar search (SIGO-660) and passes the page scroll props (system insets, Android elevation).

export function SidebarSearchResults({
  result,
  onOpenTerminal,
  onOpenComputer,
  scrollProps,
}: {
  result: SidebarSearchResult;
  onOpenTerminal: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
  onOpenComputer: (computer: { id: string; name: string }) => void;
  scrollProps?: ScrollViewProps | undefined;
}) {
  const { terminals, computers } = result;
  return (
    <FormScrollView
      className="bg-surface-grouped"
      contentContainerClassName="p-4 gap-6"
      testID="sidebar-search-results"
      {...scrollProps}
    >
      {terminals.length === 0 && computers.length === 0 && (
        <EmptyState
          icon="search"
          title="No results"
          text="Try a different terminal title, directory, or computer name."
        />
      )}
      {terminals.length > 0 && (
        <SettingsGroup caption="Terminals">
          {terminals.map(({ reference, title, folder, computerName, offline }) => (
            <SettingsRow
              key={`${reference.environmentId}:${reference.coreId}:${reference.address}`}
              label={title}
              sub={offline ? `${computerName} · Offline` : computerName}
              chevron={!offline}
              accessibilityRole="button"
              accessibilityState={{ disabled: offline }}
              testID={`sidebar-search-terminal-${reference.environmentId}-${reference.address}`}
              {...(!offline && {
                onPress: () =>
                  onOpenTerminal(reference, title, {
                    ...(folder ? { folder } : {}),
                    computer: computerName,
                  }),
              })}
            />
          ))}
        </SettingsGroup>
      )}
      {computers.length > 0 && (
        <SettingsGroup caption="Computers">
          {computers.map(({ id, name, offline }) => (
            <SettingsRow
              key={id}
              label={name}
              sub={offline ? "Offline" : "Online"}
              chevron={!offline}
              accessibilityRole="button"
              accessibilityState={{ disabled: offline }}
              testID={`sidebar-search-computer-${id}`}
              {...(!offline && { onPress: () => onOpenComputer({ id, name }) })}
            />
          ))}
        </SettingsGroup>
      )}
    </FormScrollView>
  );
}
