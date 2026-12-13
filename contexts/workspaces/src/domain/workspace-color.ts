import { z } from "zod";

export const WORKSPACE_COLORS = ["tile-1", "tile-2", "tile-3", "tile-4"] as const;

/** Workspace color: one of the four Workspace tile tones; design tokens map it to real colors. */
export const workspaceColorSchema: z.ZodEnum<{
  "tile-1": "tile-1";
  "tile-2": "tile-2";
  "tile-3": "tile-3";
  "tile-4": "tile-4";
}> = z.enum(WORKSPACE_COLORS);
export type WorkspaceColor = z.infer<typeof workspaceColorSchema>;
