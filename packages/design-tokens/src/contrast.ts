/**
 * Contrast metadata: text-like tokens declare which surfaces they render on and which role threshold applies.
 * The general contrast gate asserts across every mode x token x backing surface combination.
 */
import type { Mode, Platform } from "./modes.ts";

/**
 * WCAG 2.x: 4.5:1 for body text; 3:1 for large text / icons / control edges.
 */
export type ContrastRole = "text" | "large-text" | "icon" | "control-edge" | "disabled";

export const CONTRAST_MIN: Readonly<Record<ContrastRole, number>> = {
  text: 4.5,
  "large-text": 3,
  icon: 3,
  "control-edge": 3,
  disabled: 3,
};

/** Backing surface: a token name, or a composite surface layering a tinted color at alpha over a base surface. */
export type Surface =
  | string
  | { readonly tint: string; readonly alpha?: number; readonly over: string };

export interface ContrastWaiver {
  readonly reason: string;
  readonly min: number;
  readonly modes?: readonly Mode[];
}

export interface ContrastRequirement {
  readonly on: readonly Surface[];
  readonly role?: ContrastRole;
  readonly min?: number;
  readonly platform?: Platform;
  readonly contrastWaiver?: ContrastWaiver;
}
