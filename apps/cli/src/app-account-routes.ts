import { buildChoiceParser } from "@stricli/core";

import { command, textFlag, tokenFlags, yes, type NoFlags } from "./app-common.ts";
import { completionShells, type CompletionShell } from "./completion-scripts.ts";

export const login = command<{
  token: string | undefined;
  tokenStdin: boolean;
  noBrowser: boolean;
}>("Sign in to your Sigo account.", () => import("./account.ts").then((module) => module.login), {
  flags: {
    ...tokenFlags,
    noBrowser: {
      kind: "boolean",
      default: false,
      brief: "Print the sign-in URL without opening a browser.",
    },
  },
});

export const whoami = command<NoFlags>(
  "Show the effective Sigo account.",
  () => import("./account.ts").then((module) => module.whoami),
  { flags: {} },
);

export const logout = command<NoFlags>(
  "Clear the stored Sigo account credential.",
  () => import("./account.ts").then((module) => module.logout),
  { flags: {} },
);

export const api = command<{ yes: boolean }, [string]>(
  "Call a typed native procedure with JSON input on stdin.",
  () => import("./api-command.ts").then((module) => module.callApi),
  {
    flags: { yes },
    positional: {
      kind: "tuple",
      parameters: [
        {
          ...textFlag(
            "status, diagnostics, ownerWorkbench, ownerDevice, remoteComputer, agentCommand, or terminalWrite.",
          ),
          placeholder: "procedure",
        },
      ],
    },
  },
);

export const version = command<NoFlags>(
  "Print this Sigo build's version.",
  () => import("./version-command.ts").then((module) => module.versionCommand),
  { flags: {} },
);

export const update = command<{
  bootstrap: boolean;
  installCommand: boolean;
  binDir: string | undefined;
}>(
  "Verify and install the current signed Sigo release.",
  () => import("./update-command.ts").then((module) => module.updateCommand),
  {
    flags: {
      bootstrap: {
        kind: "boolean",
        default: false,
        brief: "Install the release this executable carries unless a newer one is selected.",
      },
      installCommand: {
        kind: "boolean",
        default: false,
        brief: "Install the sigo command shim on PATH.",
      },
      binDir: { ...textFlag("Directory for the command shim."), optional: true },
    },
  },
);

export const completion = command<NoFlags, [CompletionShell]>(
  "Print a shell completion script.",
  () => import("./completion-scripts.ts").then((module) => module.installCompletion),
  {
    flags: {},
    positional: {
      kind: "tuple",
      parameters: [{ parse: buildChoiceParser(completionShells), brief: "Shell name." }],
    },
  },
);
