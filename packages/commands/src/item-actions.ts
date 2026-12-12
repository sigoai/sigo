// Item actions (ADR-0065, DeskPalette `actions`): the Commands a Palette item's action panel lists, and the shared
// alternate-open check that the action panel, footer hint, and `Cmd+Enter` key handling all read.

import type { AnyCommand, Availability, DefaultBindings, ExecutionContext } from "./command.ts";
import type { ItemRef } from "./item-ref.ts";
import type { PaletteItem } from "./palette-item.ts";
import type { CommandRegistry } from "./registry.ts";

/** One row of an item's action panel. */
export interface ItemAction {
  readonly id: string;
  /** Title for the item's current state (for example `Remove from Favorites`). */
  readonly title: string;
  readonly bindings: DefaultBindings;
  readonly availability: Availability;
}

interface ErasedSubjectCommand<Context> {
  readonly id: string;
  readonly title: string;
  readonly defaultBindings: DefaultBindings;
  visible?(context: Context): boolean;
  label?(context: Context, subject: ItemRef): string;
  availability(context: Context, subject: ItemRef): Availability;
}

/** Commands for `ref.kind` take that ref as their subject; the registry is keyed by kind, so erasing is safe. */
function present<Context extends ExecutionContext>(
  command: AnyCommand<Context>,
  context: Context,
  ref: ItemRef,
): ItemAction | undefined {
  if (command.subject !== ref.kind) return undefined;
  const call = command as unknown as ErasedSubjectCommand<Context>;
  if (call.visible && !call.visible(context)) return undefined;
  return {
    id: call.id,
    title: call.label?.(context, ref) ?? call.title,
    bindings: call.defaultBindings,
    availability: call.availability(context, ref),
  };
}

/**
 * The action panel's rows for `item`: its primary Command, its alternate open while it has a place, then every
 * other visible Command whose subject is the item's kind, in registry order. Unavailable Commands stay listed
 * with their reason; running one still goes through `runCommand`, which checks availability again.
 */
export function itemActions<Context extends ExecutionContext>(
  registry: CommandRegistry<Context>,
  context: Context,
  item: PaletteItem,
): ItemAction[] {
  const { ref, primaryCommand, alternateCommand } = item;
  const primary = registry.get(primaryCommand);
  const first = primary && present(primary, context, ref);
  const alternate = alternateOpenAction(registry, context, item);
  const rest = registry
    .forSubject(ref.kind)
    .filter(({ id }) => id !== primaryCommand && id !== alternateCommand)
    .flatMap((command) => present(command, context, ref) ?? []);
  return [...(first ? [first] : []), ...(alternate ? [alternate] : []), ...rest];
}

/**
 * The item's alternate open (new window, right pane) when it can run for this item now, otherwise `undefined`.
 * Footer hints, the action panel, and `Cmd+Enter` read this one check, so the chord is never shown for an item
 * it cannot open and never falls back to the primary Command.
 */
export function alternateOpenAction<Context extends ExecutionContext>(
  registry: CommandRegistry<Context>,
  context: Context,
  item: PaletteItem,
): ItemAction | undefined {
  if (!item.alternateCommand) return undefined;
  const command = registry.get(item.alternateCommand);
  const action = command && present(command, context, item.ref);
  return action?.availability.available ? action : undefined;
}
