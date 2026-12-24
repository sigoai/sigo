import type { PaletteItem } from "@sigo/commands";
import { computerPaletteItems } from "@sigo/environment/contract";
import { spacePaletteItems } from "@sigo/layout/contract";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { terminalPaletteItems } from "@sigo/terminals/contract";

import { useKnownPlaces } from "../environment/known-places.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";

/**
 * The computers this browser may read, their Spaces and their terminals. From what the browser
 * already has: a search connects to no computer.
 */
export function usePalettePlaces(
  service: URL,
  computers: AccountEnvironments["environments"] | undefined,
  /** The open computer and those that trust this browser. */
  readable: readonly string[],
): readonly PaletteItem[] {
  const shown = (computers ?? []).filter(({ id }) => readable.includes(id));
  const { inboxes } = useAccountInbox();
  const places = useKnownPlaces(
    service,
    shown.map(({ id }) => id),
  );
  const items = computerPaletteItems(
    shown.map(({ id, name, online }) => ({
      environmentId: id,
      name,
      local: false,
      offline: !online,
    })),
  );
  for (const { id: environmentId, name: computer, online } of shown) {
    const known = places.find((place) => place.environmentId === environmentId);
    const spaces = known?.spaces ?? [];
    const from = { environmentId, computer, offline: !online };
    items.push(
      ...spacePaletteItems({
        ...from,
        spaces: spaces.map(({ coreId, spaceId, name, core, machine }) => ({
          coreId,
          spaceId,
          name,
          core,
          machine: machine ?? undefined,
        })),
      }),
      ...terminalPaletteItems({
        ...from,
        cores: known?.cores ?? [],
        entries: inboxes.find(({ computer: { id } }) => id === environmentId)?.inbox?.entries ?? [],
        spaceName: (coreId, terminalId) =>
          spaces.find((space) => space.coreId === coreId && space.terminals.includes(terminalId))
            ?.name,
      }),
    );
  }
  return items;
}
