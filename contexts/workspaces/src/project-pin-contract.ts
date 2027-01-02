import { z } from "zod";

import { pinnedProjectSchema } from "./project-contract.ts";

export const PROJECT_PINS_PATH = "/v1/workspaces/pinned-projects";
export const PINNED_PROJECTS_QUERY = "projects.pinned";
export const pinnedProjectsSchema: z.ZodArray<typeof pinnedProjectSchema> =
  z.array(pinnedProjectSchema);
export const accountPinnedProjectsSchema: z.ZodArray<
  z.ZodObject<{
    workspaceId: z.ZodUUID;
    workspaceName: z.ZodString;
    projects: typeof pinnedProjectsSchema;
  }>
> = z.array(
  z.object({ workspaceId: z.uuid(), workspaceName: z.string(), projects: pinnedProjectsSchema }),
);

export const PROJECT_PINS_COLLECTION = "project_pins";
export const SET_PROJECT_PIN_MUTATION = "projects.setPinned";

export const projectPinSchema: z.ZodObject<{ id: z.ZodUUID; projectId: z.ZodUUID }> = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
});
export type ProjectPin = z.infer<typeof projectPinSchema>;

export const setProjectPinInputSchema: z.ZodObject<
  { projectId: z.ZodUUID; pinned: z.ZodBoolean },
  z.core.$strict
> = z.strictObject({ projectId: z.uuid(), pinned: z.boolean() });
export const setProjectPinResultSchema: z.ZodObject<{ pinned: z.ZodBoolean }> = z.object({
  pinned: z.boolean(),
});
