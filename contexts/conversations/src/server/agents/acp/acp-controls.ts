import { z } from "zod";

import {
  CONVERSATION_COMMAND_DESCRIPTION_CHARS,
  CONVERSATION_COMMAND_HINT_CHARS,
  CONVERSATIONS_MAX_COMMANDS,
  CONVERSATIONS_MAX_CONFIG_CHOICES,
  CONVERSATIONS_MAX_CONFIG_OPTIONS,
  conversationCommandSchema,
  conversationConfigOptionSchema,
  type ConversationCommand,
  type ConversationConfigOption,
} from "../../../contract/protocol.ts";

// What a Chat bridge's agent offers beyond messages, as ACP reports it (SIGO-512): its slash commands
// (`available_commands_update`) and its settings (`configOptions`). Sigo names no setting itself.

const configOptionsSchema = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    category: z.string().nullish(),
    type: z.string(),
    currentValue: z.unknown(),
    options: z.array(
      z.looseObject({
        value: z.unknown(),
        name: z.unknown(),
        description: z.string().nullish(),
      }),
    ),
  }),
);

/**
 * The agent's settings, each a selector with its current value. Only `select` settings with a flat list of choices are
 * shown; any other kind, or one Chat cannot carry, is left out (the agent still has it, in its own terminal UI).
 */
export function parseAcpConfigOptions(value: unknown): readonly ConversationConfigOption[] {
  const options: ConversationConfigOption[] = [];
  for (const reported of configOptionsSchema.safeParse(value).data ?? []) {
    if (reported.type !== "select") continue;
    const option = conversationConfigOptionSchema.safeParse({
      id: reported.id,
      name: reported.name,
      ...(reported.category && { category: reported.category }),
      value: reported.currentValue,
      choices: reported.options.slice(0, CONVERSATIONS_MAX_CONFIG_CHOICES).map((choice) => ({
        value: choice.value,
        name: choice.name,
        description: choice.description?.slice(0, 300) || undefined,
      })),
    });
    if (option.success) options.push(option.data);
    if (options.length === CONVERSATIONS_MAX_CONFIG_OPTIONS) break;
  }
  return options;
}

const commandsSchema = z.array(
  z.looseObject({
    name: z.string(),
    description: z.string().optional(),
    input: z.looseObject({ hint: z.string().optional() }).nullish(),
  }),
);

/** The agent's commands for the `/` menu, once per name (agy reports some twice); names Chat cannot carry are left out. */
export function parseAcpCommands(value: unknown): readonly ConversationCommand[] {
  const seen = new Set<string>();
  const commands: ConversationCommand[] = [];
  for (const reported of commandsSchema.safeParse(value).data ?? []) {
    const hint = reported.input?.hint?.trim().slice(0, CONVERSATION_COMMAND_HINT_CHARS);
    const command = conversationCommandSchema.safeParse({
      name: reported.name,
      description: (reported.description ?? "").slice(0, CONVERSATION_COMMAND_DESCRIPTION_CHARS),
      ...(hint && { hint }),
    });
    if (!command.success || seen.has(command.data.name)) continue;
    seen.add(command.data.name);
    commands.push(command.data);
    if (commands.length === CONVERSATIONS_MAX_COMMANDS) break;
  }
  return commands;
}
