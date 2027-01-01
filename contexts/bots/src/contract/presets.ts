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
 * The beat all Bots at work share (Decision 0269). Their dots close and open in the first 56% of it, then rest:
 * `BOT_BEAT_PICTURES` pictures forward and the same ones back, about 30 in a second.
 */
export const BOT_BEAT_MS = 3000;
export const BOT_BEAT_PICTURES = 26;

/** How long after the first row of a list the mark in `row` starts, in milliseconds. */
export function botBeatDelay(row: number): number {
  return Math.min(row, 7) * 70;
}

/**
 * The dots of a Bot as an SVG path (MarkIcon board, Decision 0269), in a box of 24 by 24 for each picture. The size of
 * a dot follows a wave and a soft spot that are the Bot's own, and every Bot goes the whole way from faint to strong.
 * `gridSize` keeps the dots apart: 7 up to 24px, 9 below 48px, 11 from there.
 *
 * With more `pictures` they lie side by side, from the still mark to the one where every dot has half its strength. The
 * edge shrinks first and the brightest spot last.
 */
export function botHalftonePath(seed: number, gridSize: 7 | 9 | 11 = 7, pictures = 1): string {
  const step = 20 / (gridSize - 1);
  const angle = seed * 2.39996;
  const freq = 0.5 + 0.12 * (seed % 3);
  const dots: { x: number; y: number; away: number; soft: number; level: number }[] = [];
  for (let i = 0; i < gridSize; i += 1) {
    for (let j = 0; j < gridSize; j += 1) {
      const x = i * step - 10;
      const y = j * step - 10;
      const away = Math.hypot(x, y);
      if (away > 10.6) continue;
      const across = (x * Math.cos(angle) + y * Math.sin(angle)) * freq + seed;
      const spot = Math.hypot(x - 4 * Math.cos(seed * 1.9), y - 4 * Math.sin(seed * 1.3));
      const soft = Math.max(0, 1 - spot / 10);
      dots.push({ x, y, away, soft, level: 0.25 + 0.25 * Math.sin(across) + 0.5 * soft });
    }
  }
  const levels = dots.map((dot) => dot.level);
  const low = Math.min(...levels);
  const range = Math.max(...levels) - low;
  dots.sort((a, b) => b.soft - a.soft || a.away - b.away);

  let path = "";
  for (let picture = 0; picture < pictures; picture += 1) {
    const turn = pictures > 1 ? picture / (pictures - 1) : 0;
    for (const [place, dot] of dots.entries()) {
      const starts = 0.45 * (1 - place / (dots.length - 1));
      const t = Math.min(1, Math.max(0, (turn - starts) / 0.5));
      const v = ((dot.level - low) / range) * (1 - 0.5 * t * t * (3 - 2 * t));
      const size = step * (0.13 + 0.16 * v + 0.72 * v ** 2 - 0.48 * v ** 3);
      const radius = Math.min(size, 11.4 - dot.away);
      const r = fmtCoord(radius);
      const across = fmtCoord(2 * radius);
      path += `M${fmtCoord(picture * 24 + 12 + dot.x - radius)} ${fmtCoord(12 + dot.y)}a${r} ${r} 0 1 0 ${across} 0a${r} ${r} 0 1 0 -${across} 0Z`;
    }
  }
  return path;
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

/** What a new Bot could do. A press puts the words in the message field (DeskBotChat board, `state=first`). */
export const BOT_IDEAS = [
  "Take my Linear issues and open pull requests",
  "Watch Sentry and fix new errors",
  "Check pull requests against their issues",
] as const;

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
