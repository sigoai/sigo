import { absent, type Absent, type ModeValues } from "./modes.ts";

/**
 * Elevation shadows (per mode). Web emits `--elevation-*`, bridged via `@theme inline` to `shadow-*`;
 * mobile uses RN `boxShadow` strings. Dark mode conveys depth primarily via elevated surface colors, with shadows only outlining edges.
 */
export const ELEVATION: {
  readonly overlay: {
    readonly "web-dark": "0 10px 30px -6px rgba(0, 0, 0, 0.6), 0 4px 10px -2px rgba(0, 0, 0, 0.45)";
    readonly "web-light": "0 8px 24px -6px rgba(0, 0, 0, 0.14), 0 2px 6px -2px rgba(0, 0, 0, 0.1)";
    readonly "ios-dark": "0px 4px 16px rgba(0,0,0,0.4)";
    readonly "ios-light": "0px 4px 16px rgba(0,0,0,0.1)";
    readonly "android-dark": "0px 4px 16px rgba(0,0,0,0.4)";
    readonly "android-light": "0px 4px 16px rgba(0,0,0,0.1)";
  };
  readonly modal: {
    readonly "web-dark": "0 24px 70px -12px rgba(0, 0, 0, 0.55), 0 8px 22px -8px rgba(0, 0, 0, 0.4)";
    readonly "web-light": "0 24px 70px -18px rgba(0, 0, 0, 0.22)";
    readonly "ios-dark": "none";
    readonly "ios-light": "0px -2px 24px rgba(0,0,0,0.12)";
    readonly "android-dark": "none";
    readonly "android-light": "0px -2px 24px rgba(0,0,0,0.12)";
  };
  readonly "card-hover": {
    readonly "web-dark": "none";
    readonly "web-light": "0 6px 18px rgba(20, 40, 35, 0.1)";
    readonly "ios-dark": Absent;
    readonly "ios-light": Absent;
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
  readonly lift: {
    readonly "web-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "web-light": "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
    readonly "ios-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "ios-light": "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
    readonly "android-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "android-light": "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
  };
  readonly rest: {
    readonly "web-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)";
    readonly "web-light": "0 0 0 1px rgba(0, 0, 0, 0.08)";
    readonly "ios-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)";
    readonly "ios-light": "0 0 0 1px rgba(0, 0, 0, 0.08)";
    readonly "android-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)";
    readonly "android-light": "0 0 0 1px rgba(0, 0, 0, 0.08)";
  };
  readonly sidebar: {
    readonly "web-dark": "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 0.5px rgba(255, 255, 255, 0.07), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)";
    readonly "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)";
    readonly "ios-dark": Absent;
    readonly "ios-light": Absent;
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
  readonly floating: {
    readonly "web-dark": "0 0 0 0.5px rgba(0, 0, 0, 0.48), 0 6px 20px rgba(0, 0, 0, 0.42), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14)";
    readonly "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 6px 20px rgba(0, 0, 0, 0.1)";
    readonly "ios-dark": "0px 8px 30px rgba(0,0,0,0.25)";
    readonly "ios-light": "0px 8px 30px rgba(0,0,0,0.25)";
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
  readonly composer: {
    readonly "web-dark": "0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 4px 20px rgba(0, 0, 0, 0.3)";
    readonly "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 4px 20px rgba(0, 0, 0, 0.035)";
    readonly "ios-dark": Absent;
    readonly "ios-light": Absent;
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
  readonly "composer-focus": {
    readonly "web-dark": "0 0 0 0.5px rgba(255, 255, 255, 0.18), 0 4px 20px rgba(0, 0, 0, 0.45)";
    readonly "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 4px 20px rgba(0, 0, 0, 0.075)";
    readonly "ios-dark": Absent;
    readonly "ios-light": Absent;
    readonly "android-dark": Absent;
    readonly "android-light": Absent;
  };
} = {
  overlay: {
    "web-dark": "0 10px 30px -6px rgba(0, 0, 0, 0.6), 0 4px 10px -2px rgba(0, 0, 0, 0.45)",
    "web-light": "0 8px 24px -6px rgba(0, 0, 0, 0.14), 0 2px 6px -2px rgba(0, 0, 0, 0.1)",
    "ios-dark": "0px 4px 16px rgba(0,0,0,0.4)",
    "ios-light": "0px 4px 16px rgba(0,0,0,0.1)",
    "android-dark": "0px 4px 16px rgba(0,0,0,0.4)",
    "android-light": "0px 4px 16px rgba(0,0,0,0.1)",
  },
  modal: {
    "web-dark": "0 24px 70px -12px rgba(0, 0, 0, 0.55), 0 8px 22px -8px rgba(0, 0, 0, 0.4)",
    "web-light": "0 24px 70px -18px rgba(0, 0, 0, 0.22)",
    "ios-dark": "none",
    "ios-light": "0px -2px 24px rgba(0,0,0,0.12)",
    "android-dark": "none",
    "android-light": "0px -2px 24px rgba(0,0,0,0.12)",
  },
  "card-hover": {
    "web-dark": "none",
    "web-light": "0 6px 18px rgba(20, 40, 35, 0.1)",
    "ios-dark": absent("No pointer hover on mobile"),
    "ios-light": absent("No pointer hover on mobile"),
    "android-dark": absent("No pointer hover on mobile"),
    "android-light": absent("No pointer hover on mobile"),
  },
  lift: {
    "web-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "web-light":
      "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
    "ios-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "ios-light":
      "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
    "android-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "android-light":
      "0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
  },
  rest: {
    "web-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)",
    "web-light": "0 0 0 1px rgba(0, 0, 0, 0.08)",
    "ios-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)",
    "ios-light": "0 0 0 1px rgba(0, 0, 0, 0.08)",
    "android-dark": "0 0 0 1px rgba(255, 255, 255, 0.06)",
    "android-light": "0 0 0 1px rgba(0, 0, 0, 0.08)",
  },
  sidebar: {
    "web-dark":
      "inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 0 0 0.5px rgba(255, 255, 255, 0.07), 0 0 0 1px rgba(255, 255, 255, 0.1), 0 10px 28px rgba(0, 0, 0, 0.55)",
    "web-light":
      "0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 0 0 1px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(0, 0, 0, 0.08)",
    "ios-dark": absent("iPad sidebar sits flush against the edge and does not float"),
    "ios-light": absent("iPad sidebar sits flush against the edge and does not float"),
    "android-dark": absent("Android has no floating sidebar"),
    "android-light": absent("Android has no floating sidebar"),
  },
  floating: {
    "web-dark":
      "0 0 0 0.5px rgba(0, 0, 0, 0.48), 0 6px 20px rgba(0, 0, 0, 0.42), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14)",
    "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 6px 20px rgba(0, 0, 0, 0.1)",
    "ios-dark": "0px 8px 30px rgba(0,0,0,0.25)",
    "ios-light": "0px 8px 30px rgba(0,0,0,0.25)",
    "android-dark": absent(
      "Android tab bar is docked to the bottom (M3 NavigationBar), not floating",
    ),
    "android-light": absent(
      "Android tab bar is docked to the bottom (M3 NavigationBar), not floating",
    ),
  },
  composer: {
    "web-dark": "0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 4px 20px rgba(0, 0, 0, 0.3)",
    "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.1), 0 4px 20px rgba(0, 0, 0, 0.035)",
    "ios-dark": absent("Mobile composers keep their own look until the mobile Chat pass"),
    "ios-light": absent("Mobile composers keep their own look until the mobile Chat pass"),
    "android-dark": absent("Mobile composers keep their own look until the mobile Chat pass"),
    "android-light": absent("Mobile composers keep their own look until the mobile Chat pass"),
  },
  "composer-focus": {
    "web-dark": "0 0 0 0.5px rgba(255, 255, 255, 0.18), 0 4px 20px rgba(0, 0, 0, 0.45)",
    "web-light": "0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 4px 20px rgba(0, 0, 0, 0.075)",
    "ios-dark": absent("Mobile composers keep their own look until the mobile Chat pass"),
    "ios-light": absent("Mobile composers keep their own look until the mobile Chat pass"),
    "android-dark": absent("Mobile composers keep their own look until the mobile Chat pass"),
    "android-light": absent("Mobile composers keep their own look until the mobile Chat pass"),
  },
} as const satisfies Readonly<Record<string, ModeValues>>;

export const ELEVATION_USAGE: Readonly<Record<keyof typeof ELEVATION, string>> = {
  overlay: "Popover, dropdown, tooltip, toast.",
  modal: "Dialog, sheet. One step above overlay.",
  "card-hover": "Card hover. Web dark relies on the card-hover surface lift instead.",
  lift: "Floating surface lifted above the workbench, such as a work notice, toast or popover (dark adds a top inner highlight).",
  rest: "Unfocused pane card and grouped settings cards: a neutral 1px ring, no drop shadow.",
  sidebar:
    "Floating panel inside the window (desktop sidebar, home panel): a line-hair 0.5px edge plus the lift shadow (decision 0055).",
  floating:
    "Floating glass that hovers over content: the iOS floating tab bar (IOSInbox), and the small glass surfaces of Desktop (decision 0261), whose dark light line is an inset because glass refracts an outer one.",
  composer:
    "Chat composer box at rest: a hairline ring and a soft, wide, faint shadow instead of an outline (decision 0148).",
  "composer-focus":
    "Chat composer box while its field has focus: the same shadow, deeper, with a darker ring (decision 0148).",
} as const satisfies Readonly<Record<keyof typeof ELEVATION, string>>;
