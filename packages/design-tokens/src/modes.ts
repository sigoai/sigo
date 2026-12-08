/**
 * mode = platform x scheme. Six modes side by side; the same token name resolves to different values per mode.
 *
 * The design boards split into three families: Desk / Web (Linear-style), iOS (iOS 27), and Android (Material 3).
 * The web mode also serves desktop (Electron renders web); the mobile generator emits one palette each for ios and android,
 * and `ThemeProvider` picks based on `Platform.OS`. Components do not branch on platform; platform differences live solely in mode values.
 */
export const PLATFORMS = ["web", "ios", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const SCHEMES = ["dark", "light"] as const;
export type Scheme = (typeof SCHEMES)[number];

export const MODES = [
  "web-dark",
  "web-light",
  "ios-dark",
  "ios-light",
  "android-dark",
  "android-light",
] as const;
export type Mode = (typeof MODES)[number];

export function isMode(value: string): value is Mode {
  return (MODES as readonly string[]).includes(value);
}

export function modeOf(platform: Platform, scheme: Scheme): Mode {
  return `${platform}-${scheme}`;
}

export function platformOf(mode: Mode): Platform {
  return mode.slice(0, mode.indexOf("-")) as Platform;
}

/**
 * This shell does not have this slot in this mode. Must include a reason instead of omitting the key.
 * Skipped when web generates CSS; skipped when mobile generates palettes.
 */
export interface Absent {
  readonly absent: string;
}

export function absent(reason: string): Absent {
  return { absent: reason };
}

export type TokenValue = string | Absent;

/** All six modes must be present: omitting any mode fails tsc. */
export type ModeValues = Readonly<Record<Mode, TokenValue>>;

export function isAbsent(value: TokenValue): value is Absent {
  return typeof value === "object" && "absent" in value;
}

/** Literal value for a mode; absent returns undefined (the shell does not emit this slot). */
export function resolveTokenValue(value: TokenValue): string | undefined {
  return isAbsent(value) ? undefined : value;
}
