import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";

// SIGO-729 fills tombstone metadata and restores from this state.
export function ProjectDeletedSlot({ project }: ProjectDetailSlotProps) {
  return (
    <h1 className="mx-5 my-4 text-title-lg font-semibold text-fg">{project.name} was deleted</h1>
  );
}
