import {
  PROJECT_STATUS_LABELS,
  projectStatusSchema,
  type ProjectStatus,
  type WorkspaceColor,
} from "@sigo/workspaces/contract";
import { Check } from "lucide-react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../ui/index.ts";
import { WorkspaceColorRadios } from "../workspace-color-radios.tsx";
import { ProjectIcon, projectIcons, ProjectStatusIcon } from "./project-visuals.tsx";

export function ProjectStatusPicker({
  value,
  onChange,
}: {
  value: ProjectStatus;
  onChange: (value: ProjectStatus) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="small"
          aria-label={`Status: ${PROJECT_STATUS_LABELS[value]}`}
          className="rounded-capsule"
        >
          <ProjectStatusIcon status={value} />
          {PROJECT_STATUS_LABELS[value]}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Project status">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => onChange(projectStatusSchema.parse(next))}
        >
          {(["backlog", "planned", "in_progress", "paused", "completed", "canceled"] as const).map(
            (status) => (
              <DropdownMenuRadioItem key={status} value={status}>
                <ProjectStatusIcon status={status} />
                {PROJECT_STATUS_LABELS[status]}
              </DropdownMenuRadioItem>
            ),
          )}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ProjectAppearancePicker({
  icon,
  color,
  onIconChange,
  onColorChange,
}: {
  icon: string | null;
  color: WorkspaceColor;
  onIconChange: (value: string) => void;
  onColorChange: (value: WorkspaceColor) => void;
}) {
  const activeIcon = icon ?? "box";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Project icon and color"
          className="shrink-0 cursor-pointer rounded-tile focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ProjectIcon icon={icon} color={color} className="size-8" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Project appearance"
        className="flex w-fit flex-col gap-2.5"
      >
        <div className="flex flex-col gap-1.5 text-label" role="group" aria-label="Icon">
          Icon
          <div className="flex gap-1">
            {projectIcons.map(({ id, label, Icon }) => (
              <button
                type="button"
                key={id}
                aria-label={label}
                aria-pressed={activeIcon === id}
                onClick={() => onIconChange(id)}
                className={cn(
                  "relative grid size-7 cursor-pointer place-items-center rounded-inner outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus",
                  activeIcon === id && "bg-fill-selected",
                )}
              >
                <Icon aria-hidden="true" className="size-4" />
                {activeIcon === id && (
                  <Check aria-hidden="true" className="absolute right-0 bottom-0 size-2.5" />
                )}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1 text-label">
          Color
          <WorkspaceColorRadios aria-label="Project color" value={color} onChange={onColorChange} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
