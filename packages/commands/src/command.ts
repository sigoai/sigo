import type { ItemKind, ItemRefOf } from "./item-ref.ts";

export type CommandPlatform = "macos" | "windows" | "linux";

/** Whether a Command can run now; unavailable Commands always say why. */
export type Availability =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string };

/**
 * Default chords per platform in `@sigo/keymap` chord syntax (for example `Meta+Shift+p`).
 * The binding the user actually gets comes from effective binding resolution, never from these alone.
 */
export interface DefaultBindings {
  readonly macos: readonly string[];
  readonly windows: readonly string[];
  readonly linux: readonly string[];
}

/**
 * What a Command sees when it decides availability or runs: current focus, platform,
 * connectivity, and permissions. Apps extend it with their own fields.
 */
export interface ExecutionContext {
  readonly platform: CommandPlatform;
}

type SubjectArgs<Kind extends ItemKind | undefined> = Kind extends ItemKind
  ? [subject: ItemRefOf<Kind>]
  : [];

/**
 * A registered product operation (ADR-0065). Migrated shortcut actions keep their
 * `ShortcutId` string as `id` so stored custom bindings keep working.
 */
export interface Command<
  Context extends ExecutionContext = ExecutionContext,
  Kind extends ItemKind | undefined = ItemKind | undefined,
> {
  readonly id: string;
  readonly title: string;
  /** Item kind this Command acts on; `undefined` for Commands without a subject. */
  readonly subject: Kind;
  /** What the Command acts on and when it applies, for palette rows and settings. */
  readonly target?: string;
  readonly condition?: string;
  readonly defaultBindings: DefaultBindings;
  /** Hidden Commands are left out of the palette entirely; defaults to visible. */
  visible?(context: Context): boolean;
  /** Title that reflects current state (for example `Expand sidebar`, `Remove from Favorites`); defaults to `title`. */
  label?(context: Context, ...subject: SubjectArgs<Kind>): string;
  availability(context: Context, ...subject: SubjectArgs<Kind>): Availability;
  /** Delegates to the owning domain service. Returning `false` means it declined to run. */
  run(context: Context, ...subject: SubjectArgs<Kind>): void | false;
}

/** A Command of any subject kind, as stored in a registry. */
export type AnyCommand<Context extends ExecutionContext = ExecutionContext> = {
  [Kind in ItemKind | "none"]: Command<Context, Kind extends ItemKind ? Kind : undefined>;
}[ItemKind | "none"];
