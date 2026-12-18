import {
  MessageKind,
  NoticeTone,
  PermissionFileChange,
  PlanTaskStatus,
  ToolKind,
  ToolResultStatus,
  type ConfigOption,
  type ConversationAsk as ProtoConversationAsk,
  type ConversationCommand as ProtoConversationCommand,
  type ConversationEntry as ProtoConversationEntry,
  type PermissionFile,
  type ToolHunk,
} from "@sigo/daemon-protocol";

import {
  PERMISSION_KEYS,
  type ConversationAsk,
  type ConversationEntry,
  type ConversationToolKind,
} from "../contract/entry.ts";
import type { ConversationCommand, ConversationConfigOption } from "../contract/protocol.ts";

type PermissionKey = (typeof PERMISSION_KEYS)[number];

const PERMISSION_KEY_SET: ReadonlySet<string> = new Set(PERMISSION_KEYS);

function isPermissionKey(key: string): key is PermissionKey {
  return PERMISSION_KEY_SET.has(key);
}

function decodeHunks(hunks: readonly ToolHunk[]): {
  oldStart: number;
  newStart: number;
  lines: string[];
}[] {
  return hunks.map((hunk) => ({
    oldStart: hunk.oldStart,
    newStart: hunk.newStart,
    lines: [...hunk.lines],
  }));
}

function decodeToolKind(kind: ToolKind): ConversationToolKind {
  switch (kind) {
    case ToolKind.COMMAND:
      return "command";
    case ToolKind.FILE:
      return "file";
    case ToolKind.EDIT:
      return "edit";
    case ToolKind.SEARCH:
      return "search";
    case ToolKind.AGENT:
      return "agent";
    default:
      return "other";
  }
}

function decodeToolResultStatus(status: ToolResultStatus): "done" | "failed" | "interrupted" {
  switch (status) {
    case ToolResultStatus.FAILED:
      return "failed";
    case ToolResultStatus.INTERRUPTED:
      return "interrupted";
    default:
      return "done";
  }
}

function decodeNoticeTone(tone: NoticeTone): "done" | "failed" | "stopped" {
  switch (tone) {
    case NoticeTone.DONE:
      return "done";
    case NoticeTone.FAILED:
      return "failed";
    default:
      return "stopped";
  }
}

function decodePlanStatus(status: PlanTaskStatus): "pending" | "in_progress" | "completed" {
  switch (status) {
    case PlanTaskStatus.IN_PROGRESS:
      return "in_progress";
    case PlanTaskStatus.COMPLETED:
      return "completed";
    default:
      return "pending";
  }
}

function decodeAskOption(opt: ProtoConversationAsk["options"][number]) {
  return {
    label: opt.label,
    ...(opt.description !== undefined && { description: opt.description }),
    ...(opt.keys.length > 0 && { keys: [...opt.keys] }),
  };
}

function decodeAsk(ask: ProtoConversationAsk): ConversationAsk {
  return {
    ...(ask.header !== undefined && { header: ask.header }),
    question: ask.question,
    options: ask.options.map(decodeAskOption),
    ...(ask.several && { several: true as const }),
    ...(ask.questions.length > 0 && {
      questions: ask.questions.map((q) => ({
        ...(q.header !== undefined && { header: q.header }),
        question: q.question,
        options: q.options.map(decodeAskOption),
        ...(q.multiple && { multiple: true as const }),
      })),
    }),
    ...(ask.start.length > 0 && { start: [...ask.start] }),
    ...(ask.next.length > 0 && { next: [...ask.next] }),
    ...(ask.submit.length > 0 && { submit: [...ask.submit] }),
  };
}

function decodePermissionFileChange(change: PermissionFileChange): "add" | "update" | "delete" {
  switch (change) {
    case PermissionFileChange.ADD:
      return "add";
    case PermissionFileChange.DELETE:
      return "delete";
    default:
      return "update";
  }
}

function decodePermissionFiles(files: readonly PermissionFile[]) {
  return files.map((file) => ({
    path: file.path,
    change: decodePermissionFileChange(file.change),
    ...(file.moveTo !== undefined && { moveTo: file.moveTo }),
    lines: [...file.lines],
  }));
}

/** Converts a Protobuf `ConversationEntry` into the canonical contract shape. */
export function decodeProtoConversationEntry(
  entry: ProtoConversationEntry,
): ConversationEntry | undefined {
  switch (entry.kind.case) {
    case "message": {
      const m = entry.kind.value;
      const kind =
        m.kind === MessageKind.USER
          ? "user"
          : m.kind === MessageKind.ASSISTANT
            ? "assistant"
            : m.kind === MessageKind.COMPACTION
              ? "compaction"
              : "new_conversation";
      return {
        id: m.id,
        kind,
        text: m.text,
        ...(m.at !== undefined && { at: m.at }),
        ...(m.usage && { usage: { message: m.usage.message, output: m.usage.output } }),
        ...(m.continues && { continues: true as const }),
        ...(m.ask && { ask: decodeAsk(m.ask) }),
      };
    }
    case "thinking": {
      const t = entry.kind.value;
      return {
        id: t.id,
        kind: "thinking",
        text: t.text,
        ...(t.at !== undefined && { at: t.at }),
        ...(t.usage && { usage: { message: t.usage.message, output: t.usage.output } }),
        ...(t.continues && { continues: true as const }),
      };
    }
    case "toolCall": {
      const c = entry.kind.value;
      return {
        id: c.id,
        kind: "tool_call",
        toolUseId: c.toolUseId,
        tool: decodeToolKind(c.tool),
        name: c.name,
        text: c.text,
        ...(c.scope !== undefined && { scope: c.scope }),
        ...(c.file !== undefined && { file: c.file }),
        ...(c.hasInput && {
          input: c.input.map((pair) => ({ key: pair.key, value: pair.value })),
        }),
        ...(c.description !== undefined && { description: c.description }),
        ...(c.agentType !== undefined && { agentType: c.agentType }),
        ...(c.ask && { ask: decodeAsk(c.ask) }),
        ...(c.parent !== undefined && { parent: c.parent }),
        ...(c.at !== undefined && { at: c.at }),
        ...(c.usage && { usage: { message: c.usage.message, output: c.usage.output } }),
      };
    }
    case "toolResult": {
      const r = entry.kind.value;
      return {
        id: r.id,
        kind: "tool_result",
        toolUseId: r.toolUseId,
        status: decodeToolResultStatus(r.status),
        text: r.text,
        lineCount: r.lineCount,
        ...(r.exitCode !== undefined && { exitCode: r.exitCode }),
        ...(r.firstLine !== undefined && { firstLine: r.firstLine }),
        ...(r.totalLines !== undefined && { totalLines: r.totalLines }),
        ...(r.hasHunks && { hunks: decodeHunks(r.hunks) }),
        ...(r.added !== undefined && { added: r.added }),
        ...(r.removed !== undefined && { removed: r.removed }),
        ...(r.background !== undefined && { background: r.background }),
        ...(r.taskId !== undefined && { taskId: r.taskId }),
        ...(r.toolCount !== undefined && { toolCount: r.toolCount }),
        ...(r.hasDurationMs && { durationMs: r.durationMs }),
        ...(r.parent !== undefined && { parent: r.parent }),
        ...(r.at !== undefined && { at: r.at }),
      };
    }
    case "notice": {
      const n = entry.kind.value;
      return {
        id: n.id,
        kind: "notice",
        text: n.text,
        tone: decodeNoticeTone(n.tone),
        ...(n.midTurn !== undefined && { midTurn: n.midTurn }),
        ...(n.toolUseId !== undefined && { toolUseId: n.toolUseId }),
        ...(n.result !== undefined && { result: n.result }),
        ...(n.toolCount !== undefined && { toolCount: n.toolCount }),
        ...(n.hasDurationMs && { durationMs: n.durationMs }),
        ...(n.at !== undefined && { at: n.at }),
      };
    }
    case "command": {
      const c = entry.kind.value;
      return {
        id: c.id,
        kind: "command",
        text: c.text,
        ...(c.at !== undefined && { at: c.at }),
      };
    }
    case "commandOutput": {
      const o = entry.kind.value;
      return {
        id: o.id,
        kind: "command_output",
        text: o.text,
        ...(o.at !== undefined && { at: o.at }),
      };
    }
    case "permission": {
      const p = entry.kind.value;
      const options: { key: PermissionKey; text: string }[] = [];
      for (const opt of p.options) {
        if (isPermissionKey(opt.key)) {
          options.push({ key: opt.key, text: opt.text });
        }
      }
      if (options.length === 0) return undefined;
      return {
        id: p.id,
        kind: "permission",
        toolUseId: p.toolUseId,
        question: p.question,
        options,
        ...(p.escape !== undefined && { escape: p.escape }),
        ...(p.command !== undefined && { command: p.command }),
        ...(p.hasHunks && { hunks: decodeHunks(p.hunks) }),
        ...(p.added !== undefined && { added: p.added }),
        ...(p.removed !== undefined && { removed: p.removed }),
        ...(p.hasFiles && { files: decodePermissionFiles(p.files) }),
        ...(p.at !== undefined && { at: p.at }),
      };
    }
    case "plan": {
      const p = entry.kind.value;
      return {
        id: p.id,
        kind: "plan",
        replace: p.replace,
        tasks: p.tasks.map((task) => ({
          key: task.key,
          ...(task.text !== undefined && { text: task.text }),
          ...(task.active !== undefined && { active: task.active }),
          status: decodePlanStatus(task.status),
        })),
        ...(p.at !== undefined && { at: p.at }),
      };
    }
    default:
      return undefined;
  }
}

export function decodeProtoConversationEntries(
  entries: readonly ProtoConversationEntry[],
): ConversationEntry[] {
  const out: ConversationEntry[] = [];
  for (const entry of entries) {
    const decoded = decodeProtoConversationEntry(entry);
    if (decoded) out.push(decoded);
  }
  return out;
}

export function decodeProtoConversationCommands(
  commands: readonly ProtoConversationCommand[],
): ConversationCommand[] {
  return commands.map((cmd) => ({
    name: cmd.name,
    description: cmd.description,
    ...(cmd.terminal && { terminal: true as const }),
    ...(cmd.hint !== undefined && { hint: cmd.hint }),
  }));
}

export function decodeProtoConfigOptions(
  options: readonly ConfigOption[],
): ConversationConfigOption[] {
  return options.map((opt) => ({
    id: opt.id,
    name: opt.name,
    ...(opt.category !== undefined && { category: opt.category }),
    value: opt.value,
    ...(opt.label !== undefined && { label: opt.label }),
    ...(opt.note !== undefined && { note: opt.note }),
    ...(opt.more && { more: { name: opt.more.name, command: opt.more.command } }),
    choices: opt.choices.map((choice) => ({
      value: choice.value,
      name: choice.name,
      ...(choice.description !== undefined && { description: choice.description }),
      ...(choice.danger && { danger: true as const }),
    })),
  }));
}
