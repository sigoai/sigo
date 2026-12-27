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
export function paletteLink(ref: ItemRef, taskKey: (taskId: string) => string | undefined) {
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
      return workspacesLink(ref.workspaceId);
    case "project":
      return projectLink(ref.workspaceId, ref.projectId);
    case "document":
      return documentLink(ref.workspaceId, ref.documentId);
    case "task":
      return taskLink(ref.workspaceId, taskKey(ref.taskId) ?? ref.taskId);
    case "label":
      return workspaceLabelTasksLink(ref.workspaceId, ref.labelId);
    case "task-view":
      return taskViewLink(ref.workspaceId, ref.viewId);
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
