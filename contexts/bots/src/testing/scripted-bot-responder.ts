// Test support only (ADR-0057): scripted Bot replies for tests, never assembled in production.
// Host daemon integration tests feed them to a fake coding plan, and the Playwright fake coding
// agent answers with them. `sigo/no-test-doubles` keeps them out of production code.
import { randomBytes } from "node:crypto";

/** Request shape accepted by `createDefaultBotResponder`. */
export interface DefaultBotResponderRequest {
  readonly systemPrompt: string;
  readonly messages: readonly {
    readonly role: "user" | "assistant" | "toolResult" | "system";
    readonly text: string;
    readonly toolName?: string;
    readonly toolCallId?: string;
  }[];
  readonly toolNames: readonly string[];
}

export type DefaultBotResponderStep =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_call";
      readonly id?: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
      readonly text?: string;
    };

/**
 * Scripted default Bot reply. Calls `bot_update_memory` when the user asks the Bot to remember something, and otherwise replies
 * concisely referencing the Bot's identity and the user's message(s) (including steered interjections).
 */
export function createDefaultBotResponder(): (
  request: DefaultBotResponderRequest,
) => DefaultBotResponderStep {
  return (request) => {
    const soulMatch = /<soul>[\s\S]*?^#\s+([^\n]+)/m.exec(request.systemPrompt);
    const botName = soulMatch?.[1]?.trim() || "Bot";

    const lastMsg = request.messages[request.messages.length - 1];
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "bot_update_memory") {
      if (
        lastMsg.text.toLowerCase().includes("declined") ||
        lastMsg.text.toLowerCase().includes("refused")
      ) {
        return {
          kind: "text",
          text: lastMsg.text,
        };
      }
      return {
        kind: "text",
        text: `Got it — I saved that to MEMORY.md and will apply it going forward.`,
      };
    }
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "save_skill") {
      return {
        kind: "text",
        text: lastMsg.text,
      };
    }
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "read_skill") {
      const priorUser = request.messages.toReversed().find((m) => m.role === "user");
      if (
        priorUser &&
        /save\s+skill\s+([a-z0-9-]+)\s*:\s*(.+)/i.test(priorUser.text) &&
        request.toolNames.includes("save_skill")
      ) {
        const match = /save\s+skill\s+([a-z0-9-]+)\s*:\s*(.+)/i.exec(priorUser.text);
        if (match?.[1] && match[2]) {
          const slug = match[1].toLowerCase();
          const body = match[2].trim();
          return {
            kind: "tool_call",
            id: `skill_save_${randomBytes(4).toString("hex")}`,
            name: "save_skill",
            args: {
              slug,
              name: slug,
              description: body.slice(0, 140),
              body: `# ${slug}\n\n${body}`,
            },
          };
        }
      }
      return {
        kind: "text",
        text: `${botName} loaded the requested skill and is ready to apply it.`,
      };
    }
    // Collect trailing user messages since the last assistant/tool message (captures steered interjections too).
    const trailingUserTexts: string[] = [];
    for (let i = request.messages.length - 1; i >= 0; i -= 1) {
      const msg = request.messages[i];
      if (!msg) continue;
      if (msg.role === "user") trailingUserTexts.unshift(msg.text.trim());
      else break;
    }
    const combinedUser = trailingUserTexts.join(" / ").trim();
    const lastUser = trailingUserTexts[trailingUserTexts.length - 1] ?? "";

    const rememberMatch =
      /(?:^|\n)(?:please\s+)?(?:remember|save to memory|note in memory)[:\s-]+([^\n<]+)/i.exec(
        lastUser,
      );
    if (rememberMatch?.[1] && request.toolNames.includes("bot_update_memory")) {
      const entry = rememberMatch[1].trim();
      return {
        kind: "tool_call",
        id: `mem_call_${randomBytes(4).toString("hex")}`,
        name: "bot_update_memory",
        args: {
          entry,
          summary: `Saved to MEMORY.md: ${entry}`,
        },
      };
    }

    const readSkillMatch = /^read\s+skill\s+([a-z0-9-]+)\b/i.exec(lastUser);
    if (readSkillMatch?.[1] && request.toolNames.includes("read_skill")) {
      return {
        kind: "tool_call",
        id: `skill_read_${randomBytes(4).toString("hex")}`,
        name: "read_skill",
        args: { slug: readSkillMatch[1].toLowerCase() },
      };
    }

    const saveSkillMatch =
      /(?:^|\n|User request:\s*)save\s+skill\s+([a-z0-9-]+)\s*:\s*([^\n<]+)/i.exec(lastUser);
    if (saveSkillMatch?.[1] && saveSkillMatch[2] && request.toolNames.includes("save_skill")) {
      const slug = saveSkillMatch[1].toLowerCase();
      const body = saveSkillMatch[2].trim();
      return {
        kind: "tool_call",
        id: `skill_save_${randomBytes(4).toString("hex")}`,
        name: "save_skill",
        args: {
          slug,
          name: slug,
          description: body.slice(0, 140),
          body: `# ${slug}\n\n${body}`,
        },
      };
    }

    const slashSkillMatch = /^\[Invoked skill \/([a-z0-9-]+) \((.+)\)\]/i.exec(lastUser);
    if (slashSkillMatch?.[1] && slashSkillMatch[2]) {
      const slug = slashSkillMatch[1];
      const skillName = slashSkillMatch[2];
      const requestLine = /User request:\s*([^\n]+)/i.exec(lastUser)?.[1]?.trim();
      return {
        kind: "text",
        text: requestLine
          ? `${botName} applied /${slug} (${skillName}) to: "${requestLine}".`
          : `${botName} loaded /${slug} (${skillName}) and is ready to proceed.`,
      };
    }

    if (trailingUserTexts.length > 1) {
      return {
        kind: "text",
        text: `${botName} updated course with your follow-up: "${combinedUser}".`,
      };
    }

    return {
      kind: "text",
      text: `${botName} received: "${lastUser || "your message"}". Ready for the next step.`,
    };
  };
}

/**
 * Wrap the default Bot responder so conversational prompts like `"create a daily routine"` or
 * `"set up a webhook routine"` invoke `propose_routine_create` and open an inline `SettingsCard`.
 */
export function createRoutineAwareBotResponder(
  baseResponder: (request: DefaultBotResponderRequest) => DefaultBotResponderStep,
): (request: DefaultBotResponderRequest) => DefaultBotResponderStep {
  return (request) => {
    const lastMsg = request.messages[request.messages.length - 1];
    if (
      lastMsg?.role === "toolResult" &&
      (lastMsg.toolName === "propose_routine_create" ||
        lastMsg.toolName === "propose_routine_update" ||
        lastMsg.toolName === "propose_routine_delete" ||
        lastMsg.toolName === "list_routines")
    ) {
      return {
        kind: "text",
        text: lastMsg.text,
      };
    }

    if (lastMsg?.role === "user") {
      const text = lastMsg.text.trim();
      if (/\blist\s+routines\b/i.test(text) && request.toolNames.includes("list_routines")) {
        return {
          kind: "tool_call",
          id: `rtn_list_${randomBytes(4).toString("hex")}`,
          name: "list_routines",
          args: {},
        };
      }
      if (
        /\b(create|set up|schedule|add)\b.*\b(webhook)\b.*\b(routine|trigger|automation)?\b/i.test(
          text,
        ) &&
        request.toolNames.includes("propose_routine_create")
      ) {
        return {
          kind: "tool_call",
          id: `rtn_wh_${randomBytes(4).toString("hex")}`,
          name: "propose_routine_create",
          args: {
            name: "Inbound webhook triage",
            instructions: text,
            trigger: { kind: "webhook" },
          },
        };
      }
      if (
        /\b(create|set up|schedule|add)\b.*\b(routine|cron|daily|hourly|automation)\b/i.test(
          text,
        ) &&
        request.toolNames.includes("propose_routine_create")
      ) {
        const isHourly = /\bhourly\b/i.test(text);
        return {
          kind: "tool_call",
          id: `rtn_sched_${randomBytes(4).toString("hex")}`,
          name: "propose_routine_create",
          args: {
            name: isHourly ? "Hourly check-in" : "Daily triage",
            instructions: text,
            trigger: {
              kind: "schedule",
              scheduleKind: "cron",
              cron: isHourly ? "0 * * * *" : "0 9 * * 1-5",
              timezone: "UTC",
            },
          },
        };
      }
    }

    return baseResponder(request);
  };
}

const READ_ATTACHMENT = "bot_read_attachment";

/** Wrap a responder so that `"read the file"` reads the last file that Sigo names in the message, and says what is in it. */
export function createFileReadingBotResponder(
  baseResponder: (request: DefaultBotResponderRequest) => DefaultBotResponderStep,
): (request: DefaultBotResponderRequest) => DefaultBotResponderStep {
  return (request) => {
    const lastMsg = request.messages[request.messages.length - 1];
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === READ_ATTACHMENT)
      return { kind: "text", text: `The file says: ${lastMsg.text}` };
    const [attachmentId] = lastMsg?.text.match(/\batt_\w+/g)?.slice(-1) ?? [];
    if (
      lastMsg?.role === "user" &&
      /\bread the file\b/i.test(lastMsg.text) &&
      attachmentId &&
      request.toolNames.includes(READ_ATTACHMENT)
    )
      return {
        kind: "tool_call",
        id: `file_read_${randomBytes(4).toString("hex")}`,
        name: READ_ATTACHMENT,
        args: { attachmentId },
      };
    return baseResponder(request);
  };
}

const REQUEST_CONNECTION = "connectors_request_connection";

/**
 * Wrap the default Bot responder so that `"connect linear"` asks for the service, and
 * `"list the issues in linear"` calls `list_issues` on the connection that the prompt names.
 */
export function createConnectorAwareBotResponder(
  baseResponder: (request: DefaultBotResponderRequest) => DefaultBotResponderStep,
): (request: DefaultBotResponderRequest) => DefaultBotResponderStep {
  return (request) => {
    const lastMsg = request.messages[request.messages.length - 1];
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === REQUEST_CONNECTION)
      return { kind: "text", text: `About the service: ${lastMsg.text}` };
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "list_issues")
      return { kind: "text", text: `The issues: ${lastMsg.text}` };

    if (lastMsg?.role === "user" && request.toolNames.includes(REQUEST_CONNECTION)) {
      const [, action, service] =
        /\b(connect|list the issues in)\s+(github|linear)\b/i.exec(lastMsg.text) ?? [];
      const connectorId = service?.toLowerCase();
      if (action?.toLowerCase() === "connect")
        return {
          kind: "tool_call",
          id: `conn_ask_${randomBytes(4).toString("hex")}`,
          name: REQUEST_CONNECTION,
          args: { connectorId, why: "to look at your issues" },
        };
      const connectionId = service && connectionTo(service, request.systemPrompt);
      if (connectionId)
        return {
          kind: "tool_call",
          id: `conn_call_${randomBytes(4).toString("hex")}`,
          name: "connectors_call_tool",
          args: { connectionId, toolName: "list_issues", args: {} },
        };
    }

    return baseResponder(request);
  };
}

/** The connections of the Bot are JSON lines in the prompt. */
function connectionTo(service: string, prompt: string | undefined): string | undefined {
  const line = prompt
    ?.split("\n")
    .find((text) => text.toLowerCase().includes(`"service":"${service.toLowerCase()}"`));
  return line && /"connectionId":"([^"]+)"/.exec(line)?.[1];
}

/**
 * The full scripted Bot: Routine and Connector prompts first, then the default reply. This is
 * what a Bot answered with before Bots required a real model (ADR-0057).
 */
export function createScriptedBotResponder(): (
  request: DefaultBotResponderRequest,
) => DefaultBotResponderStep {
  return createRoutineAwareBotResponder(
    createConnectorAwareBotResponder(createFileReadingBotResponder(createDefaultBotResponder())),
  );
}
