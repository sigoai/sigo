import { z } from "zod";

const scope = {
  computerId: z.string(),
  targetId: z.string(),
  computer: z.string(),
  target: z.string().nullable(),
  selector: z.string(),
};

export const terminalRowSchema = z.strictObject({
  ...scope,
  name: z.string(),
  title: z.string(),
  address: z.string(),
  state: z.enum(["live", "finished"]),
});

export const spaceRowSchema = z.strictObject({
  ...scope,
  id: z.string(),
  name: z.string(),
});

export type TerminalRow = z.infer<typeof terminalRowSchema>;
export type SpaceRow = z.infer<typeof spaceRowSchema>;
