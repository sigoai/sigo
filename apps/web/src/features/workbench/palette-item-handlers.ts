import { useNavigate } from "@tanstack/react-router";

import { botLink } from "../bots/bot-links.ts";
import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import { settingsLink, settingsSectionSchema } from "../settings/settings-links.ts";
import {
  taskLink,
  workspaceLabelTasksLink,
  workspaceResourceLink,
  workspacesLink,
} from "../workspaces/workspaces-links.ts";
import { useComputerFilter } from "./computer-filter-preference.ts";
import { usePaletteFavorites } from "./palette-favorites.ts";
import { useSplitBeside } from "./pane-requests.ts";
import { useOpenScene } from "./use-open-scene.ts";
import type { PaletteSources } from "./use-palette-sources.ts";
import { FAVORITE_COMMAND_PREFIX, type PaletteItemHandlers } from "./workbench-commands.ts";

// What the Command palette's item Commands delegate to (ADR-0065, SIGO-741). Opening closes the palette first so
// focus moves to the destination; availability is read again by the registry when a Command runs.

/** Whether running Command `id` leaves the palette (opening an item); other item Commands keep it open. */
export function isNavigation(id: string): boolean {
  return !id.startsWith(FAVORITE_COMMAND_PREFIX);
}

export function usePaletteItemHandlers({
  closeForNavigation,
  routeKey,
  explainerLinkFor,
}: {
  closeForNavigation: () => void;
  explainerLinkFor: PaletteSources["explainerLinkFor"];
  /** Route key of a cached Task, if this device knows it. */
  routeKey: (taskId: string) => string | undefined;
}): PaletteItemHandlers {
  const navigate = useNavigate();
  const openScene = useOpenScene();
  const openTerminal = useOpenWorkbenchTerminal();
  const splitBeside = useSplitBeside();
  const favorites = usePaletteFavorites();
  const { setFilter } = useComputerFilter();
  return {
    openSpace: (ref) => {
      closeForNavigation();
      openScene({
        kind: "workbench",
        environmentId: ref.environmentId,
        coreId: ref.coreId,
        spaceId: ref.spaceId,
      });
    },
    openTerminal: (ref, namedPane) => {
      closeForNavigation();
      void openTerminal(
        { environmentId: ref.environmentId, coreId: ref.coreId, terminalId: ref.address },
        undefined,
        { namedPane },
      );
    },
    openBot: (ref) => {
      closeForNavigation();
      void navigate(botLink(ref.environmentId, ref.botId));
    },
    openLabelTasks: (ref) => {
      closeForNavigation();
      void navigate(workspaceLabelTasksLink(ref.workspaceId, ref.labelId));
    },
    openTask: (ref) => {
      const key = routeKey(ref.taskId);
      if (!key) return false;
      closeForNavigation();
      void navigate(taskLink(ref.workspaceId, key));
    },
    taskOpenable: (ref) => routeKey(ref.taskId) !== undefined,
    openBotConversation: (ref) => {
      closeForNavigation();
      void navigate(botLink(ref.environmentId, ref.botId));
    },
    openWorkspace: (ref) => {
      closeForNavigation();
      void navigate(workspacesLink(ref.workspaceId));
    },
    openProject: (ref) => {
      closeForNavigation();
      void navigate(workspaceResourceLink(ref.workspaceId, { kind: "project", id: ref.projectId }));
    },
    openDocument: (ref) => {
      closeForNavigation();
      void navigate(
        workspaceResourceLink(ref.workspaceId, { kind: "document", id: ref.documentId }),
      );
    },
    openExplainer: (ref) => {
      const link = explainerLinkFor(ref);
      if (!link) return false;
      closeForNavigation();
      void navigate(link);
    },
    openComputer: (ref) => {
      closeForNavigation();
      setFilter(ref.environmentId);
    },
    openSettingsPage: (ref) => {
      const section = settingsSectionSchema.safeParse(ref.pageId);
      if (!section.success) return;
      closeForNavigation();
      void navigate(settingsLink(section.data));
    },
    splitBeside: splitBeside && {
      environmentId: splitBeside.environmentId,
      coreId: splitBeside.coreId,
    },
    openBeside: (ref) => {
      if (!splitBeside) return false;
      closeForNavigation();
      splitBeside.split(ref.address);
    },
    isFavorite: favorites.isFavorite,
    toggleFavorite: (ref) => {
      favorites.toggle(ref);
    },
  };
}
