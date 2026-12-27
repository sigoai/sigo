import { parseArgs } from "node:util";

import { WORKSPACE_DATA, type WorkspaceData } from "./data.ts";

export const WORKSPACE_USAGE = `Usage: pnpm dev:workspace [--isolated] [--data demo|empty|large] [--reset] [--no-open]

  (default)      Vite and Workers from the sources; data stays in this worktree between runs
  --isolated     The built Web app and Workers on free ports with temporary data, all removed on exit.
                 Several can run at once. Use it for acceptance evidence
  --data <kind>  What new data holds: demo (default), empty, or large (10,000 Tasks)
  --reset        Delete the data of this worktree first
  --no-open      Print the address without opening a browser`;

export class WorkspaceUsageError extends Error {}

export interface WorkspaceArguments {
  isolated: boolean;
  /** Undefined when the person did not choose. */
  data: WorkspaceData | undefined;
  reset: boolean;
  open: boolean;
  help: boolean;
}

function parse(argv: readonly string[]) {
  try {
    return parseArgs({
      // pnpm passes through the `--` from `pnpm dev:workspace -- --isolated`.
      args: argv.filter((argument) => argument !== "--"),
      options: {
        isolated: { type: "boolean", default: false },
        data: { type: "string" },
        reset: { type: "boolean", default: false },
        "no-open": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }).values;
  } catch (error: unknown) {
    throw new WorkspaceUsageError(error instanceof Error ? error.message : String(error));
  }
}

export function parseWorkspaceArguments(argv: readonly string[]): WorkspaceArguments {
  const { isolated, reset, help, ...values } = parse(argv);
  const data = WORKSPACE_DATA.find((kind) => kind === values.data);
  if (values.data !== undefined && !data)
    throw new WorkspaceUsageError(
      `Unknown data "${values.data}". Choose one of: ${WORKSPACE_DATA.join(", ")}.`,
    );
  if (isolated && reset)
    throw new WorkspaceUsageError(
      "--reset cannot be used with --isolated, which always starts with new data.",
    );
  return { isolated, data, reset, open: !values["no-open"], help };
}
