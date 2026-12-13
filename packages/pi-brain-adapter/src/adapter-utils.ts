// Pure value and live-state helpers for the Pi brain adapter.
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai/utils/text";
import type { JsonObject, Wake } from "@earendil-works/pi-durable";
import type { BrainPromptSection, BrainWakeState } from "@sigo/bot-tooling";

export const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      out[key] = toJsonValue(item);
    }
    return out;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  return null;
}

export function toJsonObject(value: Record<string, unknown>): JsonObject {
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    out[key] = toJsonValue(item);
  }
  return out;
}

export function toBrainWakeState(wake: Wake): BrainWakeState {
  return {
    active: wake.active,
    ...(wake.at !== undefined && { nextWakeAt: wake.at }),
  };
}

export function serializeCompactionMessages(messages: readonly Message[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      const text = contentText(message.content).trim();
      if (text.length > 0) lines.push(`[User]: ${text}`);
    } else if (message.role === "assistant") {
      const text = message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n")
        .trim();
      if (text.length > 0) lines.push(`[Assistant]: ${text}`);
    } else if (message.role === "toolResult") {
      const text = contentText(message.content).trim();
      if (text.length > 0) lines.push(`[Tool ${message.toolName}]: ${text}`);
    }
  }
  return lines.join("\n");
}

export function extractAssistantText(message: Message | undefined): string {
  if (!message || message.role !== "assistant") return "";
  return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

export function extractLiveInputs(run: JsonValue | undefined): string[] {
  if (!run || typeof run !== "object" || Array.isArray(run)) return [];
  const inputs = run["inputs"];
  return Array.isArray(inputs)
    ? inputs.flatMap((id) => (typeof id === "number" ? [String(id)] : []))
    : [];
}

export function extractPartialLiveText(
  generation: JsonValue | undefined,
): { attempt: number; text: string; thinking: boolean } | undefined {
  if (!generation || typeof generation !== "object" || Array.isArray(generation)) return;
  const attempt = generation["attempt"];
  if (typeof attempt !== "number") return;
  const message = generation["message"];
  if (!message || typeof message !== "object" || Array.isArray(message))
    return { attempt, text: "", thinking: false };
  const content = message["content"];
  if (!Array.isArray(content)) return { attempt, text: "", thinking: false };
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      !Array.isArray(block) &&
      block["type"] === "text" &&
      typeof block["text"] === "string"
    ) {
      parts.push(block["text"]);
    }
  }
  const tail = content.at(-1);
  const thinking =
    typeof tail === "object" &&
    tail !== null &&
    !Array.isArray(tail) &&
    tail["type"] === "thinking";
  return { attempt, text: parts.join("\n"), thinking };
}

export function extractLiveTools(docs: Readonly<Record<string, JsonObject>>): Array<{
  callId: string;
  name: string;
  status: "pending" | "running" | "sleeping" | "waiting" | "done";
}> {
  const live = docs["pi.live"];
  if (!live || typeof live !== "object" || Array.isArray(live)) return [];
  const tools = live["tools"];
  if (!Array.isArray(tools)) return [];
  const out: Array<{
    callId: string;
    name: string;
    status: "pending" | "running" | "sleeping" | "waiting" | "done";
  }> = [];
  for (const item of tools) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const callId = item["callId"];
    const name = item["name"];
    const status = item["status"];
    if (
      typeof callId === "string" &&
      typeof name === "string" &&
      (status === "pending" ||
        status === "running" ||
        status === "sleeping" ||
        status === "waiting" ||
        status === "done")
    ) {
      out.push({ callId, name, status });
    }
  }
  return out;
}

export function mergePromptSections(
  base: readonly BrainPromptSection[],
  overrides: readonly BrainPromptSection[],
): BrainPromptSection[] {
  const mapByKey = new Map<string, string>();
  for (const item of base) {
    if (item.content.trim().length > 0) mapByKey.set(item.key, item.content);
  }
  for (const item of overrides) {
    if (item.content.trim().length > 0) mapByKey.set(item.key, item.content);
  }
  return Array.from(mapByKey.entries()).map(([key, content]) => ({ key, content }));
}
