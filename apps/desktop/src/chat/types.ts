/**
 * Pure acyclic view-model types and runtime parsers for native Chat snapshots delivered from
 * `sigo-conversation-client` via `SigoChat` (ADR-0086, ADR-0087).
 */

export interface PlanTaskVm {
  readonly key: string;
  readonly text: string;
  readonly activeLabel: string | null;
  readonly status: string;
}

export interface ChatToolCallRowVm {
  readonly id: string;
  readonly toolUseId: string;
  readonly toolKind: string;
  readonly name: string;
  readonly title: string;
  readonly what: string;
  readonly text: string;
  readonly output: string;
  readonly file: string | null;
  readonly diffPatch: string | null;
  readonly diffAdded: number;
  readonly diffRemoved: number;
  readonly status: string;
  readonly exitCode: number | null;
  readonly lineCount: number;
  readonly durationMs: number | null;
}

export interface ChatRowVm {
  readonly id: string;
  readonly kind: string;
  readonly role: string;
  readonly title: string;
  readonly what: string;
  readonly text: string;
  readonly output: string;
  readonly file: string | null;
  readonly diffPatch: string | null;
  readonly diffAdded: number;
  readonly diffRemoved: number;
  readonly toolKind: string | null;
  readonly status: string;
  readonly streaming: boolean;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly failedCount: number;
  readonly groupedTools: readonly ChatToolCallRowVm[];
  readonly planTasks: readonly PlanTaskVm[];
}

export interface PermissionOptionVm {
  readonly label: string;
  readonly description: string | null;
  readonly keys: readonly string[];
}

export interface PermissionPromptVm {
  readonly entryId: string;
  readonly source: string;
  readonly header: string | null;
  readonly question: string;
  readonly command: string | null;
  readonly diffPatch: string | null;
  readonly options: readonly PermissionOptionVm[];
  readonly escapeKey: string | null;
  readonly multiple: boolean;
  readonly settled: boolean;
  readonly settledLabel: string | null;
}

export interface AgentConfigChoiceVm {
  readonly value: string;
  readonly name: string;
  readonly description: string | null;
  readonly danger: boolean;
}

export interface AgentConfigMoreVm {
  readonly name: string;
  readonly command: string;
}

export interface AgentConfigOptionVm {
  readonly id: string;
  readonly name: string;
  readonly category: string | null;
  readonly value: string;
  readonly label: string | null;
  readonly note: string | null;
  readonly more: AgentConfigMoreVm | null;
  readonly choices: readonly AgentConfigChoiceVm[];
}

export interface SlashCommandVm {
  readonly name: string;
  readonly description: string;
  readonly terminal: boolean;
  readonly hint: string | null;
}

export interface ConversationStatsVm {
  readonly totalEvents: number;
  readonly snapshotsPublished: number;
  readonly rowCount: number;
  readonly hasCodeBlock: boolean;
  readonly hasDiff: boolean;
  readonly hasPermission: boolean;
}

export interface ConversationSnapshotVm {
  readonly version: number;
  readonly status: string;
  readonly conversationId: string;
  readonly terminalLabel: string;
  readonly agentName: string;
  readonly rows: readonly ChatRowVm[];
  readonly activePermission: PermissionPromptVm | null;
  readonly activePlan: readonly PlanTaskVm[];
  readonly configOptions: readonly AgentConfigOptionVm[];
  readonly commands: readonly SlashCommandVm[];
  readonly composerState: string;
  readonly draftConflict: string | null;
  readonly unavailableReason: string | null;
  readonly unavailableMessage: string | null;
  readonly needsTerminalReason: string | null;
  readonly needsTerminalMessage: string | null;
  readonly lastError: string | null;
  readonly streaming: boolean;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly reopenCount: number;
  readonly stats: ConversationStatsVm;
}

export type PaneViewMode = "terminal" | "chat";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parsePlanTasks(raw: unknown): PlanTaskVm[] {
  if (!Array.isArray(raw)) return [];
  const out: PlanTaskVm[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    out.push({
      key: asString(item.key),
      text: asString(item.text),
      activeLabel: asNullableString(item.activeLabel),
      status: asString(item.status, "pending"),
    });
  }
  return out;
}

function parseGroupedTools(raw: unknown): ChatToolCallRowVm[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatToolCallRowVm[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    out.push({
      id: asString(item.id),
      toolUseId: asString(item.toolUseId),
      toolKind: asString(item.toolKind, "other"),
      name: asString(item.name),
      title: asString(item.title),
      what: asString(item.what),
      text: asString(item.text),
      output: asString(item.output),
      file: asNullableString(item.file),
      diffPatch: asNullableString(item.diffPatch),
      diffAdded: asNumber(item.diffAdded),
      diffRemoved: asNumber(item.diffRemoved),
      status: asString(item.status, "done"),
      exitCode: asNullableNumber(item.exitCode),
      lineCount: asNumber(item.lineCount),
      durationMs: asNullableNumber(item.durationMs),
    });
  }
  return out;
}

function parseRow(raw: unknown): ChatRowVm | undefined {
  if (!isRecord(raw)) return undefined;
  const id = asString(raw.id);
  if (id.length === 0) return undefined;
  return {
    id,
    kind: asString(raw.kind, "message"),
    role: asString(raw.role, "assistant"),
    title: asString(raw.title),
    what: asString(raw.what),
    text: asString(raw.text),
    output: asString(raw.output),
    file: asNullableString(raw.file),
    diffPatch: asNullableString(raw.diffPatch),
    diffAdded: asNumber(raw.diffAdded),
    diffRemoved: asNumber(raw.diffRemoved),
    toolKind: asNullableString(raw.toolKind),
    status: asString(raw.status, "done"),
    streaming: asBool(raw.streaming),
    exitCode: asNullableNumber(raw.exitCode),
    durationMs: asNullableNumber(raw.durationMs),
    failedCount: asNumber(raw.failedCount),
    groupedTools: parseGroupedTools(raw.groupedTools),
    planTasks: parsePlanTasks(raw.planTasks),
  };
}

function parsePermission(raw: unknown): PermissionPromptVm | null {
  if (!isRecord(raw)) return null;
  const options: PermissionOptionVm[] = [];
  if (Array.isArray(raw.options)) {
    for (const opt of raw.options) {
      if (!isRecord(opt)) continue;
      const keys = Array.isArray(opt.keys)
        ? opt.keys.filter((k): k is string => typeof k === "string")
        : [];
      options.push({
        label: asString(opt.label),
        description: asNullableString(opt.description),
        keys,
      });
    }
  }
  return {
    entryId: asString(raw.entryId),
    source: asString(raw.source, "conversation"),
    header: asNullableString(raw.header),
    question: asString(raw.question),
    command: asNullableString(raw.command),
    diffPatch: asNullableString(raw.diffPatch),
    options,
    escapeKey: asNullableString(raw.escapeKey),
    multiple: asBool(raw.multiple),
    settled: asBool(raw.settled),
    settledLabel: asNullableString(raw.settledLabel),
  };
}

function parseConfigOptions(raw: unknown): AgentConfigOptionVm[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentConfigOptionVm[] = [];
  for (const opt of raw) {
    if (!isRecord(opt)) continue;
    const choices: AgentConfigChoiceVm[] = [];
    if (Array.isArray(opt.choices)) {
      for (const ch of opt.choices) {
        if (!isRecord(ch)) continue;
        choices.push({
          value: asString(ch.value),
          name: asString(ch.name),
          description: asNullableString(ch.description),
          danger: asBool(ch.danger),
        });
      }
    }
    const more = isRecord(opt.more)
      ? { name: asString(opt.more.name), command: asString(opt.more.command) }
      : null;
    out.push({
      id: asString(opt.id),
      name: asString(opt.name),
      category: asNullableString(opt.category),
      value: asString(opt.value),
      label: asNullableString(opt.label),
      note: asNullableString(opt.note),
      more,
      choices,
    });
  }
  return out;
}

function parseCommands(raw: unknown): SlashCommandVm[] {
  if (!Array.isArray(raw)) return [];
  const out: SlashCommandVm[] = [];
  for (const cmd of raw) {
    if (!isRecord(cmd)) continue;
    out.push({
      name: asString(cmd.name),
      description: asString(cmd.description),
      terminal: asBool(cmd.terminal),
      hint: asNullableString(cmd.hint),
    });
  }
  return out;
}

/** Validates and parses a JSON-encoded `ConversationSnapshot` from `SigoChat`. */
export function parseConversationSnapshot(rawJson: string): ConversationSnapshotVm | undefined {
  if (rawJson.trim().length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    // Malformed bridge JSON is ignored safely without throwing in QuickJS.
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const rows: ChatRowVm[] = [];
  if (Array.isArray(parsed.rows)) {
    for (const item of parsed.rows) {
      const row = parseRow(item);
      if (row) rows.push(row);
    }
  }
  const rawStats = isRecord(parsed.stats) ? parsed.stats : {};
  return {
    version: asNumber(parsed.version),
    status: asString(parsed.status, "connecting"),
    conversationId: asString(parsed.conversationId),
    terminalLabel: asString(parsed.terminalLabel),
    agentName: asString(parsed.agentName, "Claude Code"),
    rows,
    activePermission: parsePermission(parsed.activePermission),
    activePlan: parsePlanTasks(parsed.activePlan),
    configOptions: parseConfigOptions(parsed.configOptions),
    commands: parseCommands(parsed.commands),
    composerState: asString(parsed.composerState, "connecting"),
    draftConflict: asNullableString(parsed.draftConflict),
    unavailableReason: asNullableString(parsed.unavailableReason),
    unavailableMessage: asNullableString(parsed.unavailableMessage),
    needsTerminalReason: asNullableString(parsed.needsTerminalReason),
    needsTerminalMessage: asNullableString(parsed.needsTerminalMessage),
    lastError: asNullableString(parsed.lastError),
    streaming: asBool(parsed.streaming),
    hasOlder: asBool(parsed.hasOlder),
    loadingOlder: asBool(parsed.loadingOlder),
    reopenCount: asNumber(parsed.reopenCount),
    stats: {
      totalEvents: asNumber(rawStats.totalEvents),
      snapshotsPublished: asNumber(rawStats.snapshotsPublished),
      rowCount: asNumber(rawStats.rowCount, rows.length),
      hasCodeBlock: asBool(rawStats.hasCodeBlock),
      hasDiff: asBool(rawStats.hasDiff),
      hasPermission: asBool(rawStats.hasPermission),
    },
  };
}

/** Parses `{ "<id>": "terminal" | "chat" }` view-mode maps from `SigoChat.viewModes()`. */
export function parseViewModeMap(rawJson: string): Record<string, PaneViewMode> {
  if (rawJson.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isRecord(parsed)) return {};
    const out: Record<string, PaneViewMode> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === "chat" || value === "terminal") {
        out[key] = value;
      }
    }
    return out;
  } catch {
    // Malformed view-mode map falls back cleanly to Desktop default ("terminal").
    return {};
  }
}

function rowsEqual(a: ChatRowVm, b: ChatRowVm): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.role === b.role &&
    a.title === b.title &&
    a.what === b.what &&
    a.text === b.text &&
    a.output === b.output &&
    a.file === b.file &&
    a.diffPatch === b.diffPatch &&
    a.diffAdded === b.diffAdded &&
    a.diffRemoved === b.diffRemoved &&
    a.toolKind === b.toolKind &&
    a.status === b.status &&
    a.streaming === b.streaming &&
    a.exitCode === b.exitCode &&
    a.durationMs === b.durationMs &&
    a.failedCount === b.failedCount &&
    a.groupedTools.length === b.groupedTools.length &&
    a.planTasks.length === b.planTasks.length
  );
}

/**
 * Reconciles incoming rows while preserving object identity for unchanged items so virtualized
 * `<List>` cells avoid unnecessary QuickJS allocations during streaming.
 */
export function reconcileChatRows(
  prev: readonly ChatRowVm[],
  next: readonly ChatRowVm[],
): readonly ChatRowVm[] {
  if (
    prev.length === next.length &&
    prev.every((item, idx) => {
      const candidate = next[idx];
      return candidate !== undefined && rowsEqual(item, candidate);
    })
  ) {
    return prev;
  }
  const byId = new Map<string, ChatRowVm>();
  for (const item of prev) byId.set(item.id, item);
  return next.map((item) => {
    const existing = byId.get(item.id);
    return existing && rowsEqual(existing, item) ? existing : item;
  });
}
