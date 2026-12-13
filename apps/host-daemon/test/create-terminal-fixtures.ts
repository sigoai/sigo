import type { LayoutEdit, LayoutIntent, LayoutSpace } from "@sigo/layout/contract";
import { layoutEditSchema } from "@sigo/layout/contract";
import type { TerminalLauncher } from "@sigo/layout/server";

export const SHELL = "/bin/zsh";

export const seed: { spaces: LayoutSpace[]; futureLayout: { keep: boolean } } = {
  spaces: [
    {
      id: "sp-a",
      name: "sigo",
      folder: "",
      tabs: [
        {
          id: "tb-1",
          name: "收尾",
          root: {
            id: "tb-1",
            type: "row",
            children: [{ id: "p-1", type: "block", content: { terminal: "t7" } }],
          },
        },
      ],
    },
  ],
  futureLayout: { keep: true },
};

type CreateEdit = LayoutEdit & { intent: Extract<LayoutIntent, { kind: "create-terminal" }> };

export function create(
  version: number,
  intent: Omit<CreateEdit["intent"], "kind" | "id"> & { id?: string },
): CreateEdit {
  // Parse through the wire schema, matching the request body received by the environment.
  const edit = layoutEditSchema.parse({
    coreId: "core",
    version,
    intent: { kind: "create-terminal", id: crypto.randomUUID(), ...intent },
  });
  if (edit.intent.kind !== "create-terminal") throw new Error("not create-terminal");
  return { ...edit, intent: edit.intent };
}

/** Record launched and killed terminals; cwd defaults to /work (worktree resolution is tested by the repository test below). */
export function fakeLauncher(
  cwd: (worktree: string | null) => string | undefined = () => "/work",
): {
  launcher: TerminalLauncher;
  runs: { argv: string[]; cwd: string | null; labels: Record<string, string> }[];
  kills: string[];
} {
  const runs: { argv: string[]; cwd: string | null; labels: Record<string, string> }[] = [];
  const kills: string[] = [];
  const launcher: TerminalLauncher = {
    cwd: async (_space, worktree) => cwd(worktree),
    addWorktree: async () => ({ rejected: "failed" }),
    run: async (request) => {
      runs.push(request);
      return { address: `t${100 + runs.length}`, cwd: request.cwd ?? "/work" };
    },
    kill: async (address) => {
      kills.push(address);
    },
  };
  return { launcher, runs, kills };
}

// Access unknown fields by path in assertions.
export type Loose = any;
