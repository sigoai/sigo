import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { projectsCollectionDescriptor } from "@sigo/workspaces/client";
import type { Workspace, WorkspaceProject } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../../ui/index.ts";
import { useActiveWorkspaceTasksBridge } from "../../tasks/active-workspace-tasks-bridge.ts";
import { HighlightedTokens, WorkspacePaletteScopeBadge } from "../../tasks/task-command-search.tsx";
import { isAppleTaskKeyboard, isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { projectLink } from "../workspaces-links.ts";
import { ProjectIcon } from "./project-visuals.tsx";
import { isActiveProject } from "./workspace-projects.ts";

const emptyProjects = createStore<readonly WorkspaceProject[]>(() => []);

interface ProjectSearchPalette {
  readonly workspace: Workspace;
  readonly matches: readonly WorkspaceProject[];
}

export function useProjectSearchPalette(query: string | null): ProjectSearchPalette | null {
  const bridge = useActiveWorkspaceTasksBridge();
  const collection =
    query !== null ? bridge?.session.getCollection(projectsCollectionDescriptor) : undefined;
  const projects = useStore(collection ?? emptyProjects, (state) => state);
  if (!bridge || query === null) return null;
  const phrase = query.trim().toLocaleLowerCase();
  const terms = phrase.split(/\s+/).filter(Boolean);
  const matches = projects
    .filter((project) => {
      if (!isActiveProject(project)) return false;
      const searchable =
        `${project.name} ${project.summary} ${project.briefMarkdown}`.toLocaleLowerCase();
      return terms.every((term) => searchable.includes(term));
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
  return { workspace: bridge.workspace, matches: matches.slice(0, phrase ? 20 : 6) };
}

export function ProjectCommandSearchSection({
  palette,
  query,
  onSelect,
}: {
  palette: ProjectSearchPalette;
  query: string;
  onSelect: (workspaceId: string, project: WorkspaceProject) => void;
}) {
  if (palette.matches.length === 0) return null;
  return (
    <CommandGroup heading="Projects">
      {palette.matches.map((project) => (
        <CommandItem
          key={project.id}
          value={`project:${project.id}`}
          aria-label={project.name}
          onSelect={() => onSelect(palette.workspace.id, project)}
          className="min-h-10 gap-3 px-3 py-2"
        >
          <ProjectIcon icon={project.icon} color={project.color} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">
              <HighlightedTokens text={project.name} query={query} />
            </span>
            {project.summary && (
              <span className="truncate text-label text-fg-subtle">
                <HighlightedTokens text={project.summary} query={query} />
              </span>
            )}
          </span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

export function StandaloneProjectCommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const palette = useProjectSearchPalette(open ? query : null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTaskComposingKey(event) || event.altKey || event.shiftKey)
        return;
      if (!(isAppleTaskKeyboard ? event.metaKey : event.ctrlKey) || event.key.toLowerCase() !== "k")
        return;
      event.preventDefault();
      setQuery("");
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        anchor="top"
        size="palette"
        showCloseButton={false}
        className="gap-0 overflow-hidden p-0 sm:top-32"
        onEscapeKeyDown={(event) => {
          if (isTaskComposingKey(event)) event.preventDefault();
        }}
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search Projects in this Workspace.
        </DialogDescription>
        <Command
          shouldFilter={false}
          label="Command palette"
          onKeyDownCapture={(event) => {
            if (event.key === "Enter" && isTaskComposingKey(event)) event.stopPropagation();
          }}
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            aria-label="Search Projects"
            placeholder="Search Projects"
            trailing={
              palette && (
                <WorkspacePaletteScopeBadge
                  name={palette.workspace.name}
                  color={palette.workspace.color}
                />
              )
            }
          />
          <CommandList>
            <CommandEmpty>No Projects found</CommandEmpty>
            {palette && (
              <ProjectCommandSearchSection
                palette={palette}
                query={query}
                onSelect={(workspaceId, project) => {
                  setOpen(false);
                  void navigate(projectLink(workspaceId, project));
                }}
              />
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
