import type { Question } from "../ui/index.ts";
import { folderName } from "./spaces-model.ts";

/** Asks before programs end: what they show goes with them (rule D10). */
export function endQuestion(
  what: {
    readonly noun: "agent" | "terminal";
    readonly count: number;
    /** When it is one with a name. */
    readonly name?: string | undefined;
  },
  end: () => Promise<void>,
): Question {
  const { noun, count, name } = what;
  const one = count === 1;
  const all = `${count} ${noun}s`;
  return {
    title: `End ${one ? name || `the ${noun}` : all}?`,
    description: one
      ? "What it shows is lost, and the files it changed stay."
      : "What they show is lost, and the files they changed stay.",
    action: `End ${one ? noun : all}`,
    busy: "Ending…",
    onConfirm: end,
  };
}

export function removeMachineQuestion(name: string, remove: () => Promise<void>): Question {
  return {
    title: `Remove ${name}?`,
    description: "Its terminals keep running there, and you can add it again.",
    action: "Remove",
    busy: "Removing…",
    onConfirm: remove,
  };
}

export function removeWorktreeQuestion(
  worktree: {
    readonly name: string;
    /** The folder that goes. A Space can be named after something else. */
    readonly path: string;
    /** Empty when no branch is checked out, so nothing keeps its commits. */
    readonly branch: string;
    readonly changedFiles: number;
    readonly terminals: number;
  },
  remove: () => Promise<void>,
): Question {
  const { name, path, branch, changedFiles, terminals } = worktree;
  const lost = [
    `the folder ${folderName(path)}`,
    changedFiles === 1 ? "1 file with changes that are not committed" : "",
    changedFiles > 1 ? `${changedFiles} files with changes that are not committed` : "",
    terminals === 1 ? "1 terminal" : terminals > 1 ? `${terminals} terminals` : "",
  ].filter(Boolean);
  const list = lost.length > 1 ? `${lost.slice(0, -1).join(", ")} and ${lost.at(-1)}` : lost[0];
  return {
    title: `Remove ${name}?`,
    description: `This deletes ${list}${branch ? `, and the branch ${branch} stays` : ""}.`,
    action: "Remove worktree",
    busy: "Removing…",
    onConfirm: remove,
  };
}
