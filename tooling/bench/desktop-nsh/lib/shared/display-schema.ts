import { z } from "zod";

export const connectedDisplaySchema = z.object({
  name: z.string(),
  refreshHz: z.number().positive(),
  scaleFactor: z.number().positive(),
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export type ConnectedDisplayInfo = z.infer<typeof connectedDisplaySchema>;
