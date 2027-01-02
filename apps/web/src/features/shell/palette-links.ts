import type { ItemRef } from "@sigo/commands";

import { botLink } from "../bots/bot-links.ts";
import { computerLink, terminalRouteLink } from "../environment/computer-links.ts";
import { settingsLink, settingsSectionSchema } from "../settings/settings-links.ts";
import {
  documentLink,
  projectLink,
  taskLink,
  taskViewLink,
  workspaceLabelTasksLink,
  workspacesLink,
} from "../workspaces/workspaces-links.ts";

/** Where a Palette item is; undefined for one that is not a place, and for an Explainer. */
export function paletteLink(
  ref: ItemRef,
  taskKey: (taskId: string) => string | undefined,
  address: string | undefined,
) {
  if ("workspaceId" in ref && !address) return;
  switch (ref.kind) {
    case "computer":
      return computerLink(ref.environmentId);
    case "space":
      return computerLink(ref.environmentId, { core: ref.coreId, space: ref.spaceId });
    case "terminal":
      // Its address leads to the tab that shows it.
      return terminalRouteLink({
        environmentId: ref.environmentId,
        coreId: ref.coreId,
        terminalId: ref.address,
      });
    case "workspace":
      return workspacesLink(address);
    case "project":
      return projectLink(address!, ref.projectId);
    case "document":
      return documentLink(address!, ref.documentId);
    case "task":
      return taskLink(address!, taskKey(ref.taskId) ?? ref.taskId);
    case "label":
      return workspaceLabelTasksLink(address!, ref.labelId);
    case "task-view":
      return taskViewLink(address!, ref.viewId);
    case "bot":
      return botLink(ref.environmentId, ref.botId);
    case "settings-page": {
      const section = settingsSectionSchema.safeParse(ref.pageId);
      return section.success ? settingsLink(section.data) : undefined;
    }
    default:
      return undefined;
  }
}
