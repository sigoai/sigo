import {
  buildCommand,
  type BaseArgs,
  type BaseFlags,
  type Command,
  type TypedCommandParameters,
} from "@stricli/core";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";

export type NoFlags = Record<string, never>;

export function command<F extends BaseFlags, A extends BaseArgs = []>(
  brief: string,
  load: () => Promise<(context: CliContext, flags: F, ...args: A) => Promise<void>>,
  parameters: TypedCommandParameters<F, A, CliContext>,
): Command<CliContext> {
  return buildCommand({
    docs: { brief },
    parameters,
    async loader() {
      const action = await load();
      return async function (this: CliContext, flags: F, ...args: A) {
        try {
          await action(this, flags, ...args);
        } catch (error) {
          const failure =
            error instanceof CliFailure
              ? error
              : new CliFailure("failed", "Could not complete the command.", "sigo --help");
          this.process.exitCode = this.output.failure(failure.error);
        }
      };
    },
  });
}

export const textFlag = (brief: string) => ({ kind: "parsed", parse: String, brief }) as const;
export const computerArgument = {
  ...textFlag("Computer name, ID, or unique prefix."),
  placeholder: "computer",
  optional: true,
} as const;
export const yes = {
  kind: "boolean",
  default: false,
  brief: "Confirm this operation when prompted or running without a terminal.",
} as const;
export const web = {
  kind: "boolean",
  default: false,
  brief: "Open the selected resource in a browser.",
} as const;
export const computerFlag = {
  ...textFlag("Computer name, ID, or unique prefix."),
  optional: true,
} as const;
export const tokenFlags = {
  token: {
    ...textFlag("Personal access token. Pass --token without a value to read stdin."),
    optional: true,
  },
  tokenStdin: {
    kind: "boolean",
    default: false,
    hidden: true,
    brief: "Read a token from stdin.",
  },
} as const;
