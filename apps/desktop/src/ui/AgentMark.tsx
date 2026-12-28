import { Image, type ImageAsset, split } from "nsh";

import antigravityPng from "./assets/brands/antigravity.png";
import antigravitySvg from "./assets/brands/antigravity.svg";
import claudePng from "./assets/brands/claude.png";
import claudeSvg from "./assets/brands/claude.svg";
import codexPng from "./assets/brands/codex.png";
import codexSvg from "./assets/brands/codex.svg";
import opencodeSvg from "./assets/brands/opencode.svg";
import piSvg from "./assets/brands/pi.svg";
import sigoSvg from "./assets/brands/sigo.svg";
import { getIconAsset } from "./icon-catalog.ts";

export type BrandMarkId = "claude" | "codex" | "opencode" | "antigravity" | "pi" | "sigo";

export type AgentMarkSize = "sm" | "md" | "lg";

export interface AgentMarkProps {
  /** Agent identifier (`claude`, `claude-code`, `codex`, `opencode`, `antigravity`, `agy`, `pi`, `sigo`), or null/undefined for plain terminals. */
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
  /** The same picture as a bitmap: a native menu draws every SVG in the color of its text. */
  readonly menuAsset?: ImageAsset;
  readonly tintClass: string | null;
}

const BRAND_ENTRIES: Readonly<Record<BrandMarkId, ResolvedMark>> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    asset: claudeSvg,
    menuAsset: claudePng,
    tintClass: null,
  },
  codex: {
    id: "codex",
    label: "Codex",
    asset: codexSvg,
    menuAsset: codexPng,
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
    menuAsset: antigravityPng,
    tintClass: null,
  },
  pi: {
    id: "pi",
    label: "Pi",
    asset: piSvg,
    tintClass: "tint-fg-muted",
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
  pi: "pi",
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

/** The icon of an agent in a native menu, in its own colors like its `AgentMark`. */
export function agentMenuIcon(agent: string | null | undefined, fallback?: "shell" | "agent") {
  const mark = resolveAgentMark(agent, fallback);
  return mark.menuAsset ?? mark.asset;
}

/**
 * Brand and agent vector mark for Claude, Codex, OpenCode, Antigravity, and Sigo halftone.
 * Colored brand marks retain their brand palette; monochrome marks adapt to light and dark themes
 * via NSH semantic `tint-*` classes.
 */
export function AgentMark(props: AgentMarkProps) {
  const [passed] = split(props, ["testID"]);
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
      {...passed}
    />
  );
}
