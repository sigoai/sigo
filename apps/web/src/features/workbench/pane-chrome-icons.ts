// Pane title bar content and agent marks as renderer data (SIGO-529): the canvas draws pane title bars natively, so each catalog entry (and the gradient, mask,
// and blur marks of Codex, Antigravity, and Kiro) becomes SVG path layers with explicit paint. Same geometry as the DOM `AgentMark`.
import type {
  ChromeColor,
  ChromePaint,
  ChromeVector,
  ChromeVectorLayer,
  PaneChrome,
} from "@sigo/terminal-renderer/client";

import {
  resolveAgentIcon,
  type AgentIconEntry,
  type AgentIconShape,
} from "../../ui/agent-icons/catalog.ts";
import {
  ANTIGRAVITY_BLOBS,
  ANTIGRAVITY_MASK,
  CODEX_PATH,
  CODEX_STOPS,
  KIRO_BODY,
  KIRO_BODY_FILL,
  KIRO_EYES,
  KIRO_EYE_FILL,
  KIRO_MASK,
  KIRO_TILE,
  SVG_DEFAULT_FILL,
} from "../../ui/agent-icons/special.ts";
import type { PaneCardChrome } from "../../ui/pane-card.tsx";

/** `#rgb` / `#rrggbb` to a color (opaque black when unparsable, the SVG default fill). */
export function hexColor(value: string): ChromeColor {
  const hex = value.trim().replace(/^#/, "");
  const full = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  const parsed = Number.parseInt(full, 16);
  if (full.length !== 6 || !Number.isFinite(parsed)) return { r: 0, g: 0, b: 0, alpha: 1 };
  return { r: (parsed >> 16) & 255, g: (parsed >> 8) & 255, b: parsed & 255, alpha: 1 };
}

function paintOf(
  fill: string | undefined,
  fallback: ChromePaint | undefined,
): ChromePaint | undefined {
  if (fill === undefined) return fallback;
  if (fill === "none") return undefined;
  if (fill === "currentColor") return "current";
  return hexColor(fill);
}

const numberOf = (value: string | undefined) => Number.parseFloat(value ?? "0") || 0;

/** SVG `<rect>` (optionally rounded) as path data. */
export function rectPath(x: number, y: number, width: number, height: number, rx = 0): string {
  const r = Math.max(0, Math.min(rx, width / 2, height / 2));
  if (!r) return `M${x} ${y}H${x + width}V${y + height}H${x}Z`;
  return [
    `M${x + r} ${y}`,
    `H${x + width - r}`,
    `A${r} ${r} 0 0 1 ${x + width} ${y + r}`,
    `V${y + height - r}`,
    `A${r} ${r} 0 0 1 ${x + width - r} ${y + height}`,
    `H${x + r}`,
    `A${r} ${r} 0 0 1 ${x} ${y + height - r}`,
    `V${y + r}`,
    `A${r} ${r} 0 0 1 ${x + r} ${y}`,
    "Z",
  ].join("");
}

function shapePath(shape: AgentIconShape): string {
  if (shape.tag === "path") return shape.d;
  if (shape.tag === "rect")
    return rectPath(
      numberOf(shape.x),
      numberOf(shape.y),
      numberOf(shape.width),
      numberOf(shape.height),
      numberOf(shape.rx),
    );
  const points = shape.points
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const pairs: string[] = [];
  for (let index = 0; index + 1 < points.length; index += 2)
    pairs.push(`${index ? "L" : "M"}${points[index]} ${points[index + 1]}`);
  return `${pairs.join("")}Z`;
}

function viewBoxOf(value: string): ChromeVector["viewBox"] {
  const [x = 0, y = 0, width = 24, height = 24] = value
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return [x, y, width, height];
}

function shapesVector(entry: Extract<AgentIconEntry, { kind: "shapes" }>): ChromeVector {
  // Stroke marks are Lucide-style outlines; tinted marks fill with currentColor; others default to the SVG black fill unless a shape sets its own.
  const fallback: ChromePaint | undefined = entry.stroke
    ? undefined
    : entry.tint
      ? "current"
      : hexColor(SVG_DEFAULT_FILL);
  const layers = entry.shapes.map((shape): ChromeVectorLayer => {
    const fill = paintOf(shape.fill, fallback);
    const evenOdd =
      (shape.tag === "path" && shape.fillRule === "evenodd") || entry.fillRule === "evenodd";
    return {
      path: shapePath(shape),
      ...(fill !== undefined && { fill }),
      ...(evenOdd && { evenOdd }),
      ...(entry.stroke && { stroke: "current", strokeWidth: 2, cap: "round", join: "round" }),
    };
  });
  return { key: `agent:${entry.id}`, viewBox: viewBoxOf(entry.viewBox), layers };
}

const CODEX_VECTOR: ChromeVector = {
  key: "agent:codex",
  viewBox: [2, 2, 20, 20],
  layers: [
    {
      path: CODEX_PATH,
      fill: {
        from: [12, 3],
        to: [12, 21],
        stops: CODEX_STOPS.map(({ offset, color }) => ({ offset, color: hexColor(color) })),
      },
    },
  ],
};

const ANTIGRAVITY_VECTOR: ChromeVector = {
  key: "agent:antigravity",
  viewBox: [0, 0, 24, 24],
  layers: ANTIGRAVITY_BLOBS.map((blob) => ({
    path: blob.d,
    fill: hexColor(blob.fill),
    blur: blob.blur,
    clip: ANTIGRAVITY_MASK,
  })),
};

const KIRO_VECTOR: ChromeVector = {
  key: "agent:kiro",
  viewBox: [0, 0, KIRO_TILE.size, KIRO_TILE.size],
  layers: [
    {
      path: rectPath(0, 0, KIRO_TILE.size, KIRO_TILE.size, KIRO_TILE.radius),
      fill: hexColor(KIRO_TILE.color),
    },
    { path: KIRO_BODY, fill: hexColor(KIRO_BODY_FILL), clip: KIRO_MASK },
    ...KIRO_EYES.map((path) => ({ path, fill: hexColor(KIRO_EYE_FILL), clip: KIRO_MASK })),
  ],
};

/** Vector data of a catalog entry. */
export function agentVector(entry: AgentIconEntry): ChromeVector {
  switch (entry.kind) {
    case "shapes":
      return shapesVector(entry);
    case "codex":
      return CODEX_VECTOR;
    case "antigravity":
      return ANTIGRAVITY_VECTOR;
    case "kiro":
      return KIRO_VECTOR;
  }
}

const cache = new Map<string, PaneChrome["icon"]>();

/** Leading title bar mark for a core-reported agent (shell mark for plain terminals), with the tone `AgentMark` gives it. */
export function agentChromeIcon(agent: string | null | undefined): PaneChrome["icon"] {
  const { entry } = resolveAgentIcon(agent, "shell");
  const known = cache.get(entry.id);
  if (known) return known;
  const tone = entry.id === "kimi" ? "strong" : entry.tint ? "muted" : "brand";
  const icon = { vector: agentVector(entry), tone } as const;
  cache.set(entry.id, icon);
  return icon;
}

/** Structured title bar content a `PaneCard` publishes, in the renderer's terms. */
export function paneChromeOf(card: PaneCardChrome): PaneChrome {
  const status = card.status === "exited" ? "exited" : card.offline ? "offline" : card.status;
  return {
    focused: card.focused,
    ...(card.solo && { solo: true }),
    title: card.title,
    titleEditorWidth: card.titleEditorWidth,
    titleGroupWidth: card.titleGroupWidth,
    subtitle: card.subtitle,
    icon: agentChromeIcon(card.agent),
    status,
    muted: card.status === "exited" || card.offline,
    caption: card.caption,
    menu: card.menu,
    grid: card.grid,
    views: card.views,
  };
}
