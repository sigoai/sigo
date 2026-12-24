import type { CloseQuestionVm } from "sigo-native";

import type { Question } from "../ui/index.ts";
import { folderName } from "./spaces-model.ts";

/** Asks before agents are deleted: what they show goes with them (rule D10). */
export function deleteQuestion(
  agents: readonly { readonly name: string; readonly working: boolean }[],
  run: () => Promise<void>,
): Question {
  const count = agents.length;
  const [only] = agents;
  if (count === 1 && only) {
    return {
      title: `Delete ${only.name || "the agent"}?`,
      description: `${only.working ? "It is still working. " : ""}What it shows is lost, and the files it changed stay.`,
      action: "Delete agent",
      busy: "Deleting…",
      onConfirm: run,
    };
  }
  const working = agents.filter((agent) => agent.working).length;
  const busy =
    working === 0 ? "" : `${working} of them ${working === 1 ? "is" : "are"} still working. `;
  return {
    title: `Delete ${count} agents?`,
    description: `${busy}What they show is lost, and the files they changed stay.`,
    action: `Delete ${count} agents`,
    busy: "Deleting…",
    onConfirm: run,
  };
}

/** What a Bot works on is in worktrees of its own, which go with it. */
export function deleteBotQuestion(name: string, run: () => Promise<void>): Question {
  return {
    title: `Delete ${name}?`,
    description:
      "Its conversation, memory, tasks and unpushed changes are lost, and what it pushed stays.",
    action: "Delete Bot",
    busy: "Deleting…",
    onConfirm: run,
  };
}

const agentCount = (count: number) => `${count} ${count === 1 ? "agent" : "agents"}`;

/** Asks before a close that would end an agent at work (decision 0184). */
export function closeQuestion(
  { kind, name, working, waiting }: CloseQuestionVm,
  run: () => Promise<void>,
): Question {
  const thing = kind === "space" ? "Space" : kind;
  const both = [...working, ...waiting];
  const only = both.length === 1 ? both[0] || "An agent" : "";
  const does = [
    working.length > 0
      ? `${only || agentCount(working.length)} ${working.length === 1 ? "is" : "are"} still working`
      : "",
    waiting.length > 0
      ? `${only || agentCount(waiting.length)} ${waiting.length === 1 ? "waits" : "wait"} for you`
      : "",
  ].filter(Boolean);
  return {
    title: `Close ${name || `this ${thing}`}?`,
    description: `${does.join(" and ")}. Closing ends ${only ? "it" : "them"}.`,
    action: `Close ${thing}`,
    busy: "Closing…",
    onConfirm: run,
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
