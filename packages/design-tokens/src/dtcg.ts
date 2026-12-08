/**
 * DTCG (Design Tokens Community Group Format Module 2025.10) interop output `docs/design-system/tokens.dtcg.json`.
 * Output-only, not a source of truth: derived TS functions, contrast metadata, and absent reasons cannot be expressed in DTCG.
 *
 * Structure: six top-level mode groups (`web-dark` ...), each containing `color` (`$type: color`) and `elevation` (`$type: shadow`).
 * Direct references `var(--x)` are written as same-mode aliases `{<mode>.color.x}`; derived values like `color-mix()` are flattened to sRGB.
 * Tokens marked absent in a mode are omitted, with their reasons recorded under `$extensions["dev.sigo"].absent` on the mode group.
 */
import { type TokenEntry, tokenCatalog } from "./catalog.ts";
import { parseColor, type Rgba } from "./color.ts";
import { isAbsent, MODES, type Mode } from "./modes.ts";
import { tokenColor } from "./resolve.ts";
import { elevationLevel } from "./rules.ts";

export const DTCG_EXTENSION = "dev.sigo";

export interface DtcgColor {
  readonly colorSpace: "srgb";
  readonly components: readonly [number, number, number];
  readonly alpha: number;
  readonly hex: string;
}

export interface DtcgDimension {
  readonly value: number;
  readonly unit: "px";
}

export interface DtcgShadowLayer {
  readonly color: DtcgColor;
  readonly offsetX: DtcgDimension;
  readonly offsetY: DtcgDimension;
  readonly blur: DtcgDimension;
  readonly spread: DtcgDimension;
  readonly inset?: true;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const round = (value: number, digits: number) => Number(value.toFixed(digits));

export function dtcgColor({ r, g, b, alpha }: Rgba): DtcgColor {
  const components = [r, g, b].map((channel) => round(clamp01(channel), 4)) as [
    number,
    number,
    number,
  ];
  const hex = `#${[r, g, b]
    .map((channel) =>
      Math.round(clamp01(channel) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
  return { colorSpace: "srgb", components, alpha: round(clamp01(alpha), 3), hex };
}

/** Split on top-level commas, skipping commas inside parentheses. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

function px(raw: string): DtcgDimension {
  const match = /^(-?\d*\.?\d+)(px)?$/.exec(raw);
  if (!match || (match[2] === undefined && Number(match[1]) !== 0)) {
    throw new Error(`阴影长度只认 px：${raw}`);
  }
  return { value: Number(match[1]), unit: "px" };
}

/** CSS `box-shadow` string -> DTCG shadow layer array; `none` yields an empty array. */
export function dtcgShadow(css: string): DtcgShadowLayer[] {
  if (css.trim() === "none") return [];
  return splitTopLevel(css).map((layer) => {
    const colorMatch = /(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8})/.exec(layer);
    if (!colorMatch?.[1]) throw new Error(`阴影缺颜色：${layer}`);
    const color = dtcgColor(
      parseColor(colorMatch[1], (name) => {
        throw new Error(`阴影颜色不应引用 token：${name}`);
      }),
    );
    const words = layer.replace(colorMatch[1], " ").trim().split(/\s+/);
    const inset = words[0] === "inset";
    const lengths = (inset ? words.slice(1) : words).map(px);
    const [offsetX, offsetY, blur = { value: 0, unit: "px" }, spread = { value: 0, unit: "px" }] =
      lengths;
    if (!offsetX || !offsetY || lengths.length > 4) throw new Error(`阴影长度个数不对：${layer}`);
    return inset
      ? { color, offsetX, offsetY, blur, spread, inset: true }
      : { color, offsetX, offsetY, blur, spread };
  });
}

function colorValue(entry: TokenEntry, mode: Mode): unknown {
  const raw = entry.values[mode];
  if (isAbsent(raw)) throw new Error(`${entry.name} 在 ${mode} absent`);
  const alias = /^var\(--([\w-]+)\)$/.exec(raw);
  if (alias) return `{${mode}.color.${alias[1]}}`;
  const color = tokenColor(entry.name, mode);
  if (!color) throw new Error(`${mode} ${entry.name} 无法求值`);
  return dtcgColor(color);
}

function modeGroup(entries: readonly TokenEntry[], mode: Mode): Record<string, unknown> {
  const color: Record<string, unknown> = { $type: "color" };
  const elevation: Record<string, unknown> = { $type: "shadow" };
  const absent: Record<string, string> = {};
  for (const entry of entries) {
    const raw = entry.values[mode];
    if (isAbsent(raw)) {
      absent[entry.name] = raw.absent;
      continue;
    }
    if (entry.kind === "color") {
      color[entry.name] = { $value: colorValue(entry, mode), $description: entry.usage };
    } else {
      elevation[elevationLevel(entry.name)] = {
        $value: dtcgShadow(raw),
        $description: entry.usage,
      };
    }
  }
  return {
    $description: `Sigo ${mode}: one platform x color-scheme mode.`,
    $extensions: { [DTCG_EXTENSION]: { absent } },
    color,
    elevation,
  };
}

export function renderDtcg(
  entries: readonly TokenEntry[] = tokenCatalog(),
): Record<string, unknown> {
  return {
    $description:
      "Generated file — do not edit by hand. Generated by packages/design-tokens/scripts/generate.ts from packages/design-tokens/src (TS); after editing sources, run pnpm tokens:generate.",
    ...Object.fromEntries(MODES.map((mode) => [mode, modeGroup(entries, mode)])),
  };
}

export function renderDtcgJson(): string {
  return `${JSON.stringify(renderDtcg(), null, 2)}\n`;
}
