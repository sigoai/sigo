import type { TerminalReference } from "@sigo/terminals/contract";
import type { ScrollViewProps } from "react-native";

import type { OpenedSpaceTarget } from "../account/space-list.tsx";
import { TerminalTile } from "../account/terminal-tile.tsx";
import type { TerminalPlace } from "../terminal-link.ts";
import { EmptyState, FormScrollView, SettingsGroup, SettingsRow } from "../ui/index.ts";
import type { SidebarSearchResult } from "./sidebar-search.ts";

// Results overlaying Inbox / Spaces when sidebar search has input: Spaces, Terminals, and Computers;
// tapping a Space pushes SpaceDetail, tapping a terminal opens it, tapping a computer focuses it in Spaces.

export function SidebarSearchResults({
  result,
  onOpenSpace,
  onOpenTerminal,
  onOpenComputer,
  scrollProps,
}: {
  result: SidebarSearchResult;
  onOpenSpace?: ((target: OpenedSpaceTarget) => void) | undefined;
  onOpenTerminal: (reference: TerminalReference, title: string, place?: TerminalPlace) => void;
  onOpenComputer: (computer: { id: string; name: string }) => void;
  scrollProps?: ScrollViewProps | undefined;
}) {
  const { spaces, terminals, computers } = result;
  return (
    <FormScrollView
      className="bg-surface-grouped"
      contentContainerClassName="p-4 gap-6"
      testID="sidebar-search-results"
      {...scrollProps}
    >
      {spaces.length === 0 && terminals.length === 0 && computers.length === 0 && (
        <EmptyState
          icon="search"
          title="No results"
          text="Try a different Space, branch, terminal, or computer name."
        />
      )}
      {spaces.length > 0 && onOpenSpace && (
        <SettingsGroup caption="Spaces">
          {spaces.map(({ target, offline }) => {
            const sub = [target.branch, target.computerName, offline ? "Reconnecting" : undefined]
              .filter(Boolean)
              .join(" · ");
            return (
              <SettingsRow
                key={`${target.environmentId}:${target.coreId}:${target.spaceId}`}
                label={target.spaceName}
                sub={sub}
                leading={<TerminalTile label={target.spaceName} size="sm" />}
                chevron
                accessibilityRole="button"
                testID={`sidebar-search-space-${target.environmentId}-${target.spaceId}`}
                onPress={() => onOpenSpace(target)}
              />
            );
          })}
        </SettingsGroup>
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
