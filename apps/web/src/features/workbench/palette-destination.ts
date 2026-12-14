import type { ItemRef } from "@sigo/commands";
import { parseDocumentLinkReference } from "@sigo/documents/contract";
import { parseTaskIdentifier } from "@sigo/tasks/contract";
import { parseProjectLinkReference } from "@sigo/workspaces/contract";
import type { z } from "zod";

import type { SettingsSection } from "../settings/settings-links.ts";
import {
  linkedWorkspaceResource,
  shownWorkspaceId,
  WORKSPACES_OPEN,
  type workspaceBrowserSearchSchema,
} from "../workspaces/workspaces-links.ts";

// Which Palette item the user is looking at now, for Recent (ADR-0065). Three independent channels, each recorded on
// its own change, so opening and closing an overlay never records the page underneath twice:
// - the main area: a Bot (its page is the Bot's one Bot conversation), a Workspace, its Task, Project or Document, or a
//   Space;
// - the Settings overlay: its section is a settings page;
// - the sidebar computer filter: picking one computer is how a computer is opened.

export interface PaletteDestinationInput {
  readonly selectedBot: { readonly environmentId: string; readonly botId: string } | undefined;
  /** Workspace browser search params of the current route. */
  readonly workspaces: z.infer<typeof workspaceBrowserSearchSchema>;
  /** Cached Workspace list, to know which Workspace `workspaces=open` shows; undefined while uncached. */
  readonly workspaceList: readonly { readonly id: string }[] | undefined;
  /** The open Workspace's local Task replica: Task id of a route key, undefined when the replica lacks it. */
  readonly taskReplica: {
    readonly workspaceId: string | undefined;
    readonly taskId: (routeKey: string) => string | undefined;
  };
  readonly projectReplica?:
    | {
        readonly workspaceId: string;
        readonly projectId: (reference: string) => string | undefined;
      }
    | undefined;
  readonly documentReplica?:
    | {
        readonly workspaceId: string;
        readonly documentId: (reference: string) => string | undefined;
      }
    | undefined;
  readonly space:
    | { readonly environmentId: string; readonly coreId: string; readonly spaceId: string }
    | undefined;
  readonly settings: SettingsSection | undefined;
  /** Sidebar computer filter: `all` or an Environment id. */
  readonly computerFilter: string;
}

export interface PaletteDestinations {
  readonly main: ItemRef | undefined;
  readonly settings: ItemRef | undefined;
  readonly computer: ItemRef | undefined;
}

function workspaceDestination(input: PaletteDestinationInput): ItemRef | undefined {
  const { workspaces } = input;
  const requested = workspaces.workspaces;
  if (!requested) return undefined;
  const workspaceId = input.workspaceList
    ? shownWorkspaceId(requested, input.workspaceList)
    : requested === WORKSPACES_OPEN
      ? undefined
      : requested;
  if (!workspaceId) return undefined;
  const resource = linkedWorkspaceResource(workspaces);
  if (!resource) return { kind: "workspace", workspaceId };
  switch (resource.kind) {
    case "task": {
      // A link may name a Task the replica has not synced yet: a Task id is enough on its own; an identifier waits for
      // the replica (the view canonicalizes it), so the Task records once it is known.
      const replica = input.taskReplica;
      const taskId =
        (replica.workspaceId === workspaceId ? replica.taskId(resource.id) : undefined) ??
        (parseTaskIdentifier(resource.id) === null ? resource.id : undefined);
      return taskId ? { kind: "task", workspaceId, taskId } : undefined;
    }
    case "project": {
      const lookup = parseProjectLinkReference(resource.id);
      const replica = input.projectReplica;
      const projectId =
        (replica?.workspaceId === workspaceId ? replica.projectId(resource.id) : undefined) ??
        (lookup?.by === "id" ? lookup.value : undefined);
      return projectId ? { kind: "project", workspaceId, projectId } : undefined;
    }
    case "document": {
      const lookup = parseDocumentLinkReference(resource.id);
      const replica = input.documentReplica;
      const documentId =
        (replica?.workspaceId === workspaceId ? replica.documentId(resource.id) : undefined) ??
        (lookup?.by === "id" ? lookup.value : undefined);
      return documentId ? { kind: "document", workspaceId, documentId } : undefined;
    }
    case "design":
      // Designs are no Palette item.
      return undefined;
  }
}

/** The Palette items shown now, per channel; undefined where nothing a palette can open is shown. */
export function paletteDestinations(input: PaletteDestinationInput): PaletteDestinations {
  const main = input.selectedBot
    ? { kind: "bot" as const, ...input.selectedBot }
    : input.workspaces.workspaces
      ? workspaceDestination(input)
      : input.space && { kind: "space" as const, ...input.space };
  return {
    main,
    settings: input.settings && { kind: "settings-page", pageId: input.settings },
    computer:
      input.computerFilter === "all"
        ? undefined
        : { kind: "computer", environmentId: input.computerFilter },
  };
}
