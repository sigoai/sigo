import type { AnyCommand, Availability, ExecutionContext } from "./command.ts";
import type { ItemKind, ItemRef } from "./item-ref.ts";

/** Immutable Command registry assembled statically by each app at startup (ADR-0065). */
export interface CommandRegistry<Context extends ExecutionContext = ExecutionContext> {
  readonly commands: readonly AnyCommand<Context>[];
  get(id: string): AnyCommand<Context> | undefined;
  /** Commands acting on `kind`, or Commands without a subject when `kind` is `undefined`. */
  forSubject(kind: ItemKind | undefined): readonly AnyCommand<Context>[];
}

export function createCommandRegistry<Context extends ExecutionContext>(
  commands: readonly AnyCommand<Context>[],
): CommandRegistry<Context> {
  const byId = new Map<string, AnyCommand<Context>>();
  for (const command of commands) {
    if (byId.has(command.id)) throw new Error(`Duplicate Command id "${command.id}"`);
    byId.set(command.id, command);
  }
  const list = Object.freeze([...commands]);
  return Object.freeze({
    commands: list,
    get: (id: string) => byId.get(id),
    forSubject: (kind: ItemKind | undefined) => list.filter(({ subject }) => subject === kind),
  });
}

export type RunOutcome =
  | { readonly status: "executed" }
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "unknown" };

/** Runs a Command after checking its availability again; never runs one that became unavailable. */
export function runCommand<Context extends ExecutionContext>(
  registry: CommandRegistry<Context>,
  id: string,
  context: Context,
  subject?: ItemRef,
): RunOutcome {
  const command = registry.get(id);
  if (!command) return { status: "unknown" };
  const args = subjectArgs(command, subject);
  if (!args)
    return { status: "unavailable", reason: `${command.title} needs a ${command.subject}` };
  // AnyCommand is a union over subject kinds; subjectArgs already matched the tuple to this Command's kind.
  const call = command as unknown as ErasedCommand<Context>;
  const availability = call.availability(context, ...args);
  if (!availability.available) return { status: "unavailable", reason: availability.reason };
  if (call.run(context, ...args) === false)
    return { status: "unavailable", reason: `${command.title} did not run` };
  return { status: "executed" };
}

interface ErasedCommand<Context> {
  availability(context: Context, ...subject: readonly ItemRef[]): Availability;
  run(context: Context, ...subject: readonly ItemRef[]): void | false;
}

function subjectArgs(
  command: { readonly subject: ItemKind | undefined },
  subject: ItemRef | undefined,
): readonly ItemRef[] | undefined {
  if (command.subject === undefined) return [];
  return subject?.kind === command.subject ? [subject] : undefined;
}
