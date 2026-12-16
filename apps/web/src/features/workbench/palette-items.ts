import { botConversationPaletteItems, botPaletteItems, type BotSummary } from "@sigo/bots/contract";
import { itemRefKey, type ItemRef, type PaletteItem, type PaletteSection } from "@sigo/commands";
import { computerPaletteItems } from "@sigo/environment/contract";
import { spacePaletteItems } from "@sigo/layout/contract";
import { terminalPaletteItems } from "@sigo/terminals/contract";
import { useQueries } from "@tanstack/react-query";

import { useAccountBots } from "../bots/bots-api.ts";
import { computerClient } from "../environment/environment-api.ts";
import { useEnvironmentProjectionSnapshots } from "../environment/environment-projection.ts";
import { useInboxSnapshots } from "../inbox/inbox-api.ts";
import { computerSpaces } from "./computer-spaces.ts";
import type { Computer } from "./computers.ts";
import { layoutQuery } from "./layout-api.ts";
import { spaceTabSections } from "./palette-inside.ts";
import { terminalPaneNames } from "./palette-pane-names.ts";
import { terminalSpaceKey, terminalSpaceNames } from "./terminal-spaces.ts";
import type { PresentedAction } from "./use-action-presentation.ts";
import { useWorkbench } from "./workbench-context.ts";

// Command palette sources (ADR-0065, SIGO-736): Palette items for every computer this device holds current Access to,
// read from the snapshots earlier authorized reads left in the caches. Nothing here starts a layout read, poll,
// stream, or request: layout queries are observed disabled, Inbox stores are read without being retained, and Bot
// catalogs are read without starting their streams. A computer with no snapshot yields no Spaces or terminals.

/** Computers whose items may be shown: current Access (online, or offline with its last authorized snapshot). */
export function authorizedComputers(computers: readonly Computer[]): Computer[] {
  return computers.filter(({ status }) => status === "online" || status === "offline");
}

export interface ComputerPaletteSource {
  readonly items: readonly PaletteItem[];
  /** Environments with current Access; the authorization predicate allows only these. */
  readonly environmentIds: readonly string[];
  /** Cached Bot summary behind a Bot item, for its avatar. */
  readonly bot: (environmentId: string, botId: string) => BotSummary | undefined;
  /** Sections listed inside a container item (a Space's terminals by tab); undefined when its snapshot is not cached. */
  readonly inside: (container: ItemRef) => readonly PaletteSection[] | undefined;
}

/** Computers and their Spaces, terminals, Bots, and Bot conversations, regardless of the sidebar computer filter. */
export function useComputerPaletteItems(
  computers: readonly Computer[],
  /** Skip projecting while the palette is closed; reads stay subscribed either way so opening starts nothing. */
  open: boolean,
): ComputerPaletteSource {
  const workbench = useWorkbench();
  const shown = authorizedComputers(computers);
  // Live terminal titles come from the projection view the sidebar already follows; read it without retaining, and
  // only while open so title updates do not wake the closed palette.
  const projections = useEnvironmentProjectionSnapshots(
    (open ? shown : []).map(({ environmentId }) => ({
      client: computerClient(workbench, environmentId),
      host: workbench.host,
    })),
  );
  const directories = shown.map(
    (computer, index) => projections[index]?.projection?.directory ?? computer.directory,
  );
  const environmentIds = shown.map(({ environmentId }) => environmentId);
  const cores = shown.flatMap(({ environmentId }, index) =>
    (directories[index]?.cores ?? []).map((core) => ({ environmentId, core })),
  );
  const layouts = useQueries({
    queries: cores.map(({ environmentId, core }) =>
      layoutQuery(computerClient(workbench, environmentId), core.coreId, false),
    ),
  });
  const inboxes = useInboxSnapshots(environmentIds);
  const { bots, presenceByEnv } = useAccountBots(
    environmentIds,
    shown.map((computer) => ({
      environmentId: computer.environmentId,
      name: computer.name,
      offline: computer.status === "offline",
      isCloud: computer.isCloud,
      cloudState: computer.cloudState,
      quotaExhausted: computer.quotaExhausted,
    })),
    false,
  );
  const botsByKey = new Map(bots.map((bot) => [`${bot.environmentId}\n${bot.id}`, bot]));
  const bot = (environmentId: string, botId: string) => botsByKey.get(`${environmentId}\n${botId}`);
  if (!open) return { items: [], environmentIds, bot, inside: () => undefined };

  const layoutOf = new Map(
    cores.map(({ environmentId, core }, index) => [
      `${environmentId}\n${core.coreId}`,
      layouts[index]?.data,
    ]),
  );
  const entries = inboxes.flatMap(({ inbox }) => inbox?.entries ?? []);
  const items = shown.flatMap(({ environmentId, name, status }, index) => {
    const directory = directories[index];
    const offline = status === "offline";
    const botSnapshot = {
      computer: name,
      offline: offline || Boolean(presenceByEnv.get(environmentId)?.offline),
      bots: bots.filter((summary) => summary.environmentId === environmentId),
    };
    const botItems = [...botPaletteItems(botSnapshot), ...botConversationPaletteItems(botSnapshot)];
    if (!directory) return botItems;
    const coreLayouts = directory.cores.map(({ coreId }) =>
      layoutOf.get(`${environmentId}\n${coreId}`),
    );
    const spaceNames = terminalSpaceNames(directory.cores, coreLayouts);
    const paneNames = new Map(
      directory.cores.map(({ coreId }, index) => [
        coreId,
        terminalPaneNames(
          coreLayouts[index]?.value?.spaces.flatMap(({ tabs }) => tabs.map(({ root }) => root)) ??
            [],
        ),
      ]),
    );
    return spacePaletteItems({
      environmentId,
      computer: name,
      offline,
      spaces: computerSpaces(directory.cores, coreLayouts),
    }).concat(
      terminalPaletteItems({
        environmentId,
        computer: name,
        offline,
        cores: directory.cores,
        entries,
        spaceName: (coreId, address) => spaceNames.get(terminalSpaceKey(coreId, address)),
        paneNames: (coreId, address) => paneNames.get(coreId)?.get(address),
      }),
      botItems,
    );
  });
  items.push(
    ...computerPaletteItems(
      shown.map(({ environmentId, name, local, status }) => ({
        environmentId,
        name,
        local,
        offline: status === "offline",
      })),
    ),
  );
  const byKey = new Map(items.map((item) => [itemRefKey(item.ref), item]));
  /** A Space's terminals grouped by tab, from the same cached layout and directory as its items (DeskPalette inside). */
  const inside = (container: ItemRef) => {
    if (container.kind !== "space") return undefined;
    const { environmentId, coreId, spaceId } = container;
    const index = shown.findIndex((computer) => computer.environmentId === environmentId);
    const core = directories[index]?.cores.find((entry) => entry.coreId === coreId);
    const view = layoutOf.get(`${environmentId}\n${coreId}`);
    const space = view?.value?.spaces.find(({ id }) => id === spaceId);
    if (!core || !space) return undefined;
    return spaceTabSections({
      environmentId,
      coreId,
      space,
      terminals: core.terminals,
      items: byKey,
      home: view?.home,
      offline: shown[index]?.status === "offline",
    });
  };
  return { items, environmentIds, bot, inside };
}

/** Command items from the registry presentation: unavailable Commands stay listed with their reason. */
export function commandPaletteItems(actions: readonly PresentedAction[]): PaletteItem[] {
  return actions.map((action) => {
    const unavailable = action.unavailable ?? (action.local ? "Runs in terminal" : undefined);
    const subtitle = action.unavailable
      ? `Unavailable · ${action.unavailable}`
      : (unavailable ??
        (["rename-pane", "copy-terminal-id"].includes(action.id) ? action.target : undefined));
    return {
      ref: { kind: "command", commandId: action.id },
      title: action.label,
      ...(subtitle && { subtitle }),
      accessories: {
        shortcut: action.bindings,
        ...(unavailable && { unavailable }),
      },
      searchTerms: action.id === "copy-terminal-id" ? ["pane"] : [],
      primaryCommand: action.id,
      enterable: false,
    };
  });
}
