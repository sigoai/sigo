import type { PaletteItem } from "@sigo/commands";

import { PROJECT_STATUS_LABELS, type WorkspaceProject } from "./project-contract.ts";

// Workspace and Project Palette items (ADR-0065, SIGO-739): pure projections of the cached Workspace list
// and the open Workspace's local replica.

/** Primary Command of a Workspace Palette item: open the Workspaces view on it. */
export const OPEN_WORKSPACE_COMMAND = "open-workspace";
/** Primary Command of a Project Palette item: open the Project in its Workspace. */
export const OPEN_PROJECT_COMMAND = "open-project";

const ROLE_LABELS = { owner: "Owner", member: "Member", guest: "Guest" } as const;

export interface WorkspacePaletteEntry {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly role: keyof typeof ROLE_LABELS;
}

/** One item per Workspace the account belongs to; the subtitle is its key and the account's role (`PAY · Owner`). */
export function workspacePaletteItems(workspaces: readonly WorkspacePaletteEntry[]): PaletteItem[] {
  return workspaces.map((workspace) => ({
    ref: { kind: "workspace", workspaceId: workspace.id },
    title: workspace.name,
    subtitle: `${workspace.key} · ${ROLE_LABELS[workspace.role]}`,
    searchTerms: [workspace.key],
    primaryCommand: OPEN_WORKSPACE_COMMAND,
    enterable: false,
  }));
}

/** Projects of one Workspace; the subtitle is the Workspace and the Project status (`Payments · In progress`). */
export function projectPaletteItems(snapshot: {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly projects: readonly Pick<
    WorkspaceProject,
    "id" | "name" | "status" | "summary" | "briefMarkdown" | "deletedAt"
  >[];
}): PaletteItem[] {
  const { workspaceId, workspaceName } = snapshot;
  return snapshot.projects
    .filter(({ deletedAt }) => deletedAt === null)
    .map((project) => ({
      ref: { kind: "project", workspaceId, projectId: project.id },
      title: project.name,
      subtitle: `${workspaceName} · ${PROJECT_STATUS_LABELS[project.status]}`,
      searchTerms: [project.summary, project.briefMarkdown].filter(Boolean),
      primaryCommand: OPEN_PROJECT_COMMAND,
      enterable: false,
    }));
}
