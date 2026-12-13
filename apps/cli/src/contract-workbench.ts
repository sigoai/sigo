import { z } from "zod";

import { agentRowSchema } from "./agent-output.ts";
import { envelope, workbenchIssueSchema } from "./contract-shared.ts";
import { spaceRowSchema, terminalRowSchema } from "./workbench-output.ts";

const agentListFields = {
  agents: z.array(agentRowSchema),
  issues: z.array(workbenchIssueSchema),
};

export const terminalListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("terminal_list"),
  terminals: z.array(terminalRowSchema),
  issues: z.array(workbenchIssueSchema),
});

export const terminalViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("terminal_view"),
  terminal: terminalRowSchema,
  text: z.string(),
});

export const terminalSendOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("terminal_send"),
  terminal: terminalRowSchema,
});

export const terminalExecOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("terminal_exec"),
  terminal: terminalRowSchema,
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().int().min(0).max(255).nullable(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
});

export const spaceListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("space_list"),
  spaces: z.array(spaceRowSchema),
  issues: z.array(workbenchIssueSchema),
});

export const spaceOpenOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("space_open"),
  space: spaceRowSchema,
  url: z.url(),
});

export const chatOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("chat_output"),
  text: z.string(),
});

export const chatExitOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("chat_exit"),
  status: z.number().int(),
});

export const inboxOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("inbox"),
  ...agentListFields,
});

export const agentListOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("agent_list"),
  ...agentListFields,
});

export const agentViewOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("agent_view"),
  agent: agentRowSchema,
});

export const agentReplyOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("agent_reply"),
  selector: z.string(),
});

export const agentStopOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("agent_stop"),
  selector: z.string(),
});

export const agentStateOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("agent_state"),
  selector: z.string(),
  state: agentRowSchema.shape.state,
});

export const agentWaitOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("agent_wait"),
  selector: z.string(),
  state: z.literal("Done"),
  until: z.literal("done"),
});

export const terminalAttachDataOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("terminal_attach_data"),
  encoding: z.literal("base64"),
  data: z.base64(),
});

export const terminalAttachStatusOutputSchema = z.strictObject({
  ...envelope,
  type: z.literal("terminal_attach_status"),
  state: z.enum([
    "waking",
    "waiting_for_terminal",
    "observing",
    "controlling",
    "reconnecting",
    "approval_required",
    "notice",
  ]),
  message: z.string().optional(),
  requestId: z.string().optional(),
});
