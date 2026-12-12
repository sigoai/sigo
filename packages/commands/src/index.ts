// Public entry of @sigo/commands (ADR-0065). SIGO-735 adds the Command registry model; SIGO-747 adds matching, ranking, Palette memory, and Favorites.
export const COMMANDS_PACKAGE = "@sigo/commands" as const;

export { ITEM_KINDS, itemRefKey, type ItemKind, type ItemRef, type ItemRefOf } from "./item-ref.ts";
export type {
  AnyCommand,
  Availability,
  Command,
  CommandPlatform,
  DefaultBindings,
  ExecutionContext,
} from "./command.ts";
export {
  createCommandRegistry,
  runCommand,
  type CommandRegistry,
  type RunOutcome,
} from "./registry.ts";
export type { PaletteItem, PaletteItemAccessories, Scope } from "./palette-item.ts";
