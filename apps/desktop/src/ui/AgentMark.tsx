import { Image, type ImageAsset, View } from "nsh";

import antigravitySvg from "./assets/brands/antigravity.svg";
import claudeSvg from "./assets/brands/claude.svg";
import codexSvg from "./assets/brands/codex.svg";
import opencodeSvg from "./assets/brands/opencode.svg";
import sigoSvg from "./assets/brands/sigo.svg";
import { getIconAsset } from "./icon-catalog.ts";
import { Icon } from "./Icon.tsx";

export type BrandMarkId = "claude" | "codex" | "opencode" | "antigravity" | "sigo";

export type AgentMarkSize = "sm" | "md" | "lg";

export interface AgentMarkProps {
  /** Agent identifier (`claude`, `claude-code`, `codex`, `opencode`, `antigravity`, `agy`, `sigo`), or null/undefined for plain terminals. */
  agent?: string | null;
  /** Icon used when `agent` is omitted or empty. */
  fallback?: "shell" | "agent";
  /** `"sm"` (14px), `"md"` (16px, default), or `"lg"` (20px). */
  size?: AgentMarkSize;
  class?: string;
  accessibilityLabel?: string;
  testID?: string;
}

interface ResolvedMark {
  readonly id: BrandMarkId | "shell" | "agent";
  readonly label: string;
  readonly asset: ImageAsset;
  readonly tintClass: string | null;
}

const BRAND_ENTRIES: Readonly<Record<BrandMarkId, ResolvedMark>> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    asset: claudeSvg,
    tintClass: null,
  },
  codex: {
    id: "codex",
    label: "Codex",
    asset: codexSvg,
    tintClass: null,
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    asset: opencodeSvg,
    tintClass: "tint-fg-muted",
  },
  antigravity: {
    id: "antigravity",
    label: "Antigravity",
    asset: antigravitySvg,
    tintClass: null,
  },
  sigo: {
    id: "sigo",
    label: "Sigo",
    asset: sigoSvg,
    tintClass: "tint-fg",
  },
};

const ALIAS_MAP: Readonly<Record<string, BrandMarkId>> = {
  claude: "claude",
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
  antigravity: "antigravity",
  agy: "antigravity",
  sigo: "sigo",
};

const SIZE_CLASSES: Readonly<Record<AgentMarkSize, string>> = {
  sm: "w-3.5 h-3.5",
  md: "w-4 h-4",
  lg: "w-5 h-5",
};

export function resolveAgentMark(
  agent: string | null | undefined,
  fallback: "shell" | "agent" = "shell",
): ResolvedMark {
  const normalized = agent?.trim().toLowerCase() ?? "";
  if (normalized.length > 0) {
    const brandId = ALIAS_MAP[normalized];
    if (brandId !== undefined) return BRAND_ENTRIES[brandId];
  }
  // A program with no mark of its own, such as `zsh`: the caller knows whether it is an agent.
  const name = agent?.trim();
  if (fallback === "agent") {
    return {
      id: "agent",
      label: name || "Agent",
      asset: getIconAsset("sparkles"),
      tintClass: "tint-fg-muted",
    };
  }
  return {
    id: "shell",
    label: name || "Terminal",
    asset: getIconAsset("terminal"),
    tintClass: "tint-fg-muted",
  };
}

export function getBrandAsset(brand: BrandMarkId): ImageAsset {
  return BRAND_ENTRIES[brand].asset;
}

/**
 * Brand and agent vector mark for Claude, Codex, OpenCode, Antigravity, and Sigo halftone.
 * Colored brand marks retain their brand palette; monochrome marks adapt to light and dark themes
 * via NSH semantic `tint-*` classes.
 */
export function AgentMark(props: AgentMarkProps) {
  const resolved = () => resolveAgentMark(props.agent, props.fallback ?? "shell");
  const classes = () => {
    const size = SIZE_CLASSES[props.size ?? "md"];
    const tint = resolved().tintClass;
    const parts = ["shrink-0", size];
    if (tint) parts.push(tint);
    if (props.class) parts.push(props.class);
    return parts.join(" ");
  };

  return (
    <Image
      src={resolved().asset}
      class={classes()}
      accessible={true}
      accessibilityLabel={props.accessibilityLabel ?? resolved().label}
      role="image"
      {...(props.testID !== undefined && { testID: props.testID })}
    />
  );
}

const BOT_TONES = ["bg-fg-bot-1", "bg-fg-bot-2", "bg-fg-bot-3", "bg-fg-bot-4", "bg-fg-bot-5"];

/** The round 16px mark of a Bot in its own color, or gray (`null`) when it is off. */
export function BotMark(props: { readonly tone: number | null }) {
  const tone = () =>
    props.tone === null ? "bg-fg-subtle" : (BOT_TONES[props.tone - 1] ?? "bg-fg-bot-5");
  return (
    <View
      class={`w-4 h-4 shrink-0 rounded-(--radius-capsule) items-center justify-center ${tone()}`}
    >
      <Icon name="bot" size="xs" tone="on-accent" />
    </View>
  );
}
