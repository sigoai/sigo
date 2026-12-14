// Primitive helpers and palette types shared by platform palettes (primitives.ts).

/** Reference another token (`var(--name)`), re-evaluated per scope; the mobile generator expands it in the same mode. */
export function ref(token: string): string {
  return `var(--${token})`;
}

export function mix(base: string, over: string, percent: number): string {
  return `color-mix(in oklch, ${base}, ${over} ${percent}%)`;
}

/** Semi-transparent foreground wash: works over any surface. */
export function foregroundWash(percent: number): string {
  return mix("transparent", ref("fg"), percent);
}

/** Board palette for one family. Keys follow the board variable meanings without platform names. */
export interface FamilyPalette {
  readonly background: string;
  readonly card: string;
  readonly modal: string;
  readonly foreground: string;
  readonly muted: string;
  readonly text3: string;
  readonly hair: string;
  readonly border: string;
  readonly accent: string;
  readonly accentForeground: string;
  readonly accentDim: string;
  readonly attention: string;
  readonly attentionDim: string;
  readonly active: string;
  readonly activeDim: string;
  readonly done: string;
  readonly doneDim: string;
  readonly destructive: string;
  readonly destructiveForeground: string;
  readonly scrim: string;
}

export type Schemes<T> = { readonly dark: T; readonly light: T };
