import type { Board } from "./boards.ts";
import { stateValues, type BoardEntry, type BoardException } from "./manifest.ts";
import { expectedShots, type Shot } from "./shots.ts";

/**
 * Explicit exceptions (`exceptions` on a manifest record): board states the implementation deliberately does not match.
 * An exception covers a state when every attribute it names is set in the state to one of its listed values.
 */

export function exceptionCovers(exception: BoardException, state: Record<string, string>): boolean {
  return Object.entries(exception.state).every(([axis, value]) => {
    const actual = state[axis];
    return actual !== undefined && stateValues(value).includes(actual);
  });
}

/** The first exception of the record that covers the shot, if any. */
export function coveringException(entry: BoardEntry, shot: Shot): BoardException | undefined {
  return entry.exceptions?.find((exception) => exceptionCovers(exception, shot.state));
}

function stateLabel(state: Record<string, string>): string {
  return Object.entries(state)
    .map(([axis, value]) => `${axis}=${stateValues(value).join(" / ")}`)
    .join(", ");
}

/**
 * Problems with the exceptions of one record: attributes or values the board does not have, an empty state on a record
 * that names a state, or a state that covers none of the record's own states.
 */
export function exceptionProblems(board: Board, entry: BoardEntry): string[] {
  const axes = new Map(board.axes.map((axis) => [axis.name, axis.options]));
  const shots = expectedShots(board, [entry]);
  return (entry.exceptions ?? []).flatMap((exception, index) => {
    const at = `exceptions[${index}]`;
    const coveredAxes = Object.entries(exception.state);
    if (coveredAxes.length === 0) {
      // An empty state covers exactly the board default, so it fits only a record that names no state either.
      return axes.size === 0 || Object.keys(entry.state).length === 0
        ? []
        : [`${at}: state is empty; name the board state the exception covers`];
    }
    const problems: string[] = [];
    for (const [axis, value] of coveredAxes) {
      const options = axes.get(axis);
      if (!options) {
        problems.push(
          `${at}: state.${axis} is not a state attribute of the board (options: ${[...axes.keys()].join(", ") || "none"})`,
        );
        continue;
      }
      for (const option of stateValues(value)) {
        if (!options.includes(option)) {
          problems.push(
            `${at}: state.${axis}=${option} is not a value of the board (${options.join(" / ")})`,
          );
        }
      }
    }
    if (problems.length > 0) return problems;
    if (!shots.some((shot) => exceptionCovers(exception, shot.state))) {
      return [
        `${at}: state ${stateLabel(exception.state)} covers no state of this record (${stateLabel(entry.state) || "no state"})`,
      ];
    }
    return [];
  });
}
