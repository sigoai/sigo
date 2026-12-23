import { type Accessor, computed, effect, lifecycle, signal, untracked } from "nsh";
import { z } from "zod";

// The usage ring under the Chat composer (decision 0119 section 1, ADR-0053): the limits that the
// terminal's agent last reported on its computer.

const limitsAgentSchema = z.enum(["claude-code", "codex", "antigravity"]);
export type LimitsAgent = z.infer<typeof limitsAgentSchema>;

const agentLimitsSchema = z
  .object({
    agent: limitsAgentSchema,
    reportedAtMs: z.number(),
    windows: z
      .array(
        z.object({
          kind: z.enum(["session", "weekly", "other"]),
          label: z.string().nullable(),
          usedPercent: z.number().min(0).max(100),
          resetsAtMs: z.number().nullable(),
        }),
      )
      .min(1),
  })
  .nullable();

export type AgentLimits = NonNullable<z.infer<typeof agentLimitsSchema>>;
type LimitWindow = AgentLimits["windows"][number];

export interface ChatUsageWindowVm {
  /** `5-hour limit`. */
  readonly name: string;
  /** `5-hour`, for the accessible name of the ring. */
  readonly short: string;
  /** A whole number from 0 to 100. */
  readonly usedPercent: number;
  /** `Resets 3:40 PM`; null when the agent gave no time. */
  readonly resets: string | null;
}

export interface ChatUsageVm {
  /** `Updated 2 min ago`. */
  readonly updated: string;
  readonly windows: readonly ChatUsageWindowVm[];
}

const MINUTE_MS = 60_000;

export function parseLimitsAgent(raw: unknown): LimitsAgent | null {
  return limitsAgentSchema.nullable().catch(null).parse(raw);
}

function updatedLabel(reportedAtMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - reportedAtMs) / MINUTE_MS);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `Updated ${days} ${days === 1 ? "day" : "days"} ago`;
}

function resetsLabel(resetsAtMs: number, nowMs: number): string {
  if (resetsAtMs <= nowMs) return "Reset";
  const today = new Date(nowMs).toDateString() === new Date(resetsAtMs).toDateString();
  const at = new Date(resetsAtMs).toLocaleTimeString([], {
    ...(!today && { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
  return `Resets ${at}`;
}

function windowNames(window: LimitWindow): Pick<ChatUsageWindowVm, "name" | "short"> {
  if (window.kind === "other") {
    return { name: window.label ?? "Usage limit", short: window.label ?? "limit" };
  }
  const short = window.kind === "session" ? "5-hour" : "weekly";
  const name = window.kind === "session" ? "5-hour limit" : "Weekly limit";
  // Antigravity reports the same two windows for each group of models.
  return window.label === null
    ? { name, short }
    : { name: `${window.label}: ${name}`, short: `${window.label} ${short}` };
}

export function chatUsage(limits: AgentLimits, nowMs: number): ChatUsageVm {
  return {
    updated: updatedLabel(limits.reportedAtMs, nowMs),
    windows: limits.windows.map((window) => {
      // The vendor gave the time, so a window past it has reset (ADR-0053).
      const reset = window.resetsAtMs !== null && window.resetsAtMs <= nowMs;
      return {
        ...windowNames(window),
        // Rounded down, so 100% always means used up.
        usedPercent: reset ? 0 : Math.floor(window.usedPercent),
        resets: window.resetsAtMs === null ? null : resetsLabel(window.resetsAtMs, nowMs),
      };
    }),
  };
}

export interface ChatUsageOptions {
  /** Whether this Chat is on screen in its window. */
  readonly open: Accessor<boolean>;
  readonly agent: Accessor<LimitsAgent | null>;
  /** The agent's limits as JSON, `null` when it reported none. */
  readonly read: () => Promise<string>;
}

/**
 * The usage to show, or null without a report. Claude Code and Codex readings are files, so they
 * are read each minute while Chat is visible. Reading Antigravity's runs `agy`, so that happens
 * once each time Chat opens. A hidden Chat reads nothing and has no timer (ADR-0093).
 */
export function createChatUsage(options: ChatUsageOptions): Accessor<ChatUsageVm | null> {
  const limits = signal<AgentLimits | null>(null);
  const now = signal(Date.now());
  const agent = computed(() => options.agent());
  const open = computed(() => options.open());
  const visible = computed(() => open() && lifecycle() !== "background");

  const read = async () => {
    try {
      const parsed = agentLimitsSchema.safeParse(JSON.parse(await options.read()));
      if (parsed.success) limits.set(parsed.data);
    } catch {
      // The last report still holds, with the time it was made. Without one there is no ring.
    }
  };

  // A reconnect hides the agent's name for a moment, which is no new opening of Chat.
  let readSinceOpen = false;
  effect(() => {
    if (!open()) readSinceOpen = false;
    else if (agent() === "antigravity" && !readSinceOpen) {
      readSinceOpen = true;
      untracked(() => void read());
    }
  });

  effect(() => {
    const current = agent();
    if (!visible() || current === null) return;
    const tick = async () => {
      await (current === "antigravity" ? null : read());
      now.set(Date.now());
    };
    untracked(() => void tick());
    const timer = setInterval(() => void tick(), MINUTE_MS);
    return () => clearInterval(timer);
  });

  return computed(() => {
    const latest = limits();
    return latest !== null && latest.agent === agent() ? chatUsage(latest, now()) : null;
  });
}
