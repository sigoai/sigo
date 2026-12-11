/** Canonical Bot creation template identifiers (Decision 0052). */
export const BOT_PRESET_IDS = ["issue-to-pr", "sentry-hotfix", "pr-acceptance", "blank"] as const;

export type BotPresetId = (typeof BOT_PRESET_IDS)[number];

/** Bot avatar accent tone index mapping to `--fg-bot-1` .. `--fg-bot-5`. */
export type BotAvatarTone = 1 | 2 | 3 | 4 | 5;

/** Deterministic halftone avatar identity: circle dot pattern + single accent tone, never emoji/cartoon. */
export interface BotAvatar {
  readonly seed: number;
  readonly tone: BotAvatarTone;
}

export interface BotPresetDefinition {
  readonly id: BotPresetId;
  readonly label: string;
  readonly defaultName: string;
  readonly defaultResponsibility: string;
  readonly defaultAvatar: BotAvatar;
  readonly openingSummary: string;
}

export const BOT_PRESETS: readonly BotPresetDefinition[] = [
  {
    id: "issue-to-pr",
    label: "Issue → PR",
    defaultName: "Nova",
    defaultResponsibility:
      "Takes issues assigned to it in Linear and GitHub, fixes them on a branch, and opens a PR with evidence.",
    defaultAvatar: { seed: 5, tone: 5 },
    openingSummary: "I turn issues into PRs with evidence.",
  },
  {
    id: "sentry-hotfix",
    label: "Sentry hotfix",
    defaultName: "Sentry on-call",
    defaultResponsibility:
      "Monitors Sentry alerts, reproduces crashes on a branch, and opens a verified hotfix PR.",
    defaultAvatar: { seed: 2, tone: 3 },
    openingSummary: "I triage Sentry alerts and prepare verified hotfix PRs.",
  },
  {
    id: "pr-acceptance",
    label: "PR acceptance",
    defaultName: "PR acceptance",
    defaultResponsibility:
      "Reviews pull requests against acceptance criteria, runs verification checks, and summarizes delivery evidence.",
    defaultAvatar: { seed: 3, tone: 2 },
    openingSummary: "I verify pull requests against acceptance criteria and gather evidence.",
  },
  {
    id: "blank",
    label: "Blank",
    defaultName: "",
    defaultResponsibility: "",
    defaultAvatar: { seed: 1, tone: 1 },
    openingSummary: "I am ready to help whenever you assign work or share instructions.",
  },
] as const;

export function getBotPreset(id: BotPresetId): BotPresetDefinition {
  const found = BOT_PRESETS.find((preset) => preset.id === id);
  if (found) return found;
  return BOT_PRESETS[0]!;
}

const NEXT_TONE: Readonly<Record<BotAvatarTone, BotAvatarTone>> = {
  1: 2,
  2: 3,
  3: 4,
  4: 5,
  5: 1,
};

function fmtCoord(value: number): string {
  return value.toFixed(2);
}

/** Cycle to the next halftone seed and accent tone (1..5) for the avatar swap button. */
export function nextBotAvatar(current: BotAvatar): BotAvatar {
  const nextTone = NEXT_TONE[current.tone];
  const nextSeed = (current.seed % 97) + 1;
  return { seed: nextSeed, tone: nextTone };
}

/**
 * Deterministic halftone dot SVG path in a 24x24 viewBox (matching DeskShell / DeskBotNew / DeskBotChat boards).
 * Produces circular halftone dots modulated by a seeded wave and off-center blob.
 */
export function botHalftonePath(seed: number, gridSize = 7): string {
  const radius = 10;
  const count = Math.max(5, Math.min(13, Math.round(gridSize)));
  const step = (2 * radius) / (count - 1);
  const paths: string[] = [];
  const angle = seed * 2.39996;
  const fx = Math.cos(angle);
  const fy = Math.sin(angle);
  const cx = 12 + 4 * Math.cos(seed * 1.9);
  const cy = 12 + 4 * Math.sin(seed * 1.3);
  const freq = 0.5 + 0.12 * (seed % 3);

  for (let i = 0; i < count; i += 1) {
    for (let j = 0; j < count; j += 1) {
      const x = 12 - radius + i * step;
      const y = 12 - radius + j * step;
      const distCenter = Math.hypot(x - 12, y - 12);
      if (distCenter > 10.6) continue;
      const wave = 0.5 + 0.5 * Math.sin(((x - 12) * fx + (y - 12) * fy) * freq + seed);
      const blob = Math.max(0, 1 - Math.hypot(x - cx, y - cy) / 10);
      const dotR = Math.min(step * (0.14 + 0.36 * (0.5 * wave + 0.5 * blob)), 11 - distCenter);
      if (dotR > 0.12) {
        paths.push(
          `M${fmtCoord(x - dotR)} ${fmtCoord(y)} a${fmtCoord(dotR)} ${fmtCoord(dotR)} 0 1 0 ${fmtCoord(2 * dotR)} 0 a${fmtCoord(dotR)} ${fmtCoord(dotR)} 0 1 0 ${fmtCoord(-2 * dotR)} 0 Z`,
        );
      }
    }
  }
  return paths.join(" ");
}

/** Build initial `SOUL.md` markdown from creation inputs and optional imported `SOUL.md` / `AGENTS.md`. */
export function buildInitialSoulMarkdown(options: {
  readonly name: string;
  readonly preset: BotPresetId;
  readonly responsibility: string;
  readonly importedSoul?: string | undefined;
  readonly importedAgents?: string | undefined;
}): string {
  const parts: string[] = [];
  const customSoul = options.importedSoul?.trim();
  if (customSoul) {
    parts.push(customSoul);
  } else {
    const presetDef = getBotPreset(options.preset);
    const role = options.responsibility.trim() || presetDef.defaultResponsibility;
    parts.push(`# ${options.name}\n`);
    if (role) {
      parts.push(`## Responsibility\n\n${role}\n`);
    }
    parts.push(
      [
        "## Default Guardrails",
        "",
        "- Merging to main requires explicit human approval.",
        "- Pause on login, 2FA, or credential prompts.",
        "- Limit each single coding session to at most 2 hours.",
      ].join("\n"),
    );
  }
  const importedAgents = options.importedAgents?.trim();
  if (importedAgents) {
    parts.push(`\n## Imported AGENTS.md\n\n${importedAgents}`);
  }
  return `${parts.join("\n\n").trimEnd()}\n`;
}

/** Build initial `MEMORY.md` markdown from optional imported `MEMORY.md`. */
export function buildInitialMemoryMarkdown(importedMemory?: string): string {
  const custom = importedMemory?.trim();
  if (custom) {
    return `${custom}\n`;
  }
  return "# Memory\n\nNo saved notes yet.\n";
}

/** Count bulleted memory notes inside a `MEMORY.md` document. */
export function countMemoryNotes(markdown: string): number {
  let count = 0;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*[-*]\s+\S/.test(line)) count += 1;
  }
  return count;
}

/** Default Bot name pre-filled in the single-screen New Bot creation flow (DeskBotNew). */
export const DEFAULT_NEW_BOT_NAME = "Nova";

/** Default Bot halftone avatar pre-filled in the single-screen New Bot creation flow (DeskBotNew). */
export const DEFAULT_NEW_BOT_AVATAR: BotAvatar = { seed: 5, tone: 5 };

/** Fixed starter prompts shown in a newly created Bot's first message (DeskBotNew board). */
export const BOT_CONVERSATION_STARTERS: readonly string[] = [
  "Take issues assigned to me and open PRs with evidence",
  "Watch Sentry and fix new errors on a branch",
  "Review PRs against their checklist",
] as const;

/** Default three-guardrails summary displayed beneath first-message starters (DeskBotNew board). */
export const DEFAULT_GUARDRAILS_SUMMARY =
  "Three guardrails are on by default: merging to main needs your approval, stop at login or 2FA, and a single task session lasts at most 2 hours.";

/** Format the created separator copy for a newly created Bot (DeskBotNew board). */
export function formatBotCreatedNotice(
  runtime: "local" | "cloud",
  computerName?: string | null,
): string {
  const runtimeLabel =
    runtime === "cloud" ? "the cloud computer" : computerName?.trim() || "this computer";
  return `Just created · running on ${runtimeLabel}`;
}

/** Build the Bot's opening greeting in its single continuous conversation (DeskBotNew board, Decision 0052). */
export function buildOpeningAssistantMessage(name: string): string {
  return `I am ${name}. What should I take on? Pick a starter, or just tell me in your own words.`;
}
