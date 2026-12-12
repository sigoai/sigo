import { agentRequestSchema } from "@sigo/host-daemon/cli-agent-contract";
import { z } from "zod";

export const agentRowSchema = z.strictObject({
  selector: z.string(),
  computerId: z.string(),
  computer: z.string(),
  targetId: z.string(),
  target: z.string().nullable(),
  address: z.string(),
  name: z.string(),
  state: z.enum(["Needs you", "In progress", "Done", "Idle", "Error"]),
  agent: z.string().nullable(),
  message: z.string().nullable(),
  progress: z.number().nullable(),
  request: agentRequestSchema.nullable(),
});

export type AgentRow = z.infer<typeof agentRowSchema>;
