import {
  buildApplication,
  buildRouteMap,
  ExitCode,
  run,
  text_en,
  type StricliProcess,
} from "@stricli/core";

import { api, completion, login, logout, update, version, whoami } from "./app-account-routes.ts";
import {
  chat,
  computer,
  daemon,
  device,
  doctor,
  foreground,
  open,
  overview,
  status,
  unlink,
} from "./app-computer-routes.ts";
import { agent, inbox, space, terminal } from "./app-workbench-routes.ts";
import { document, project, task, workspace } from "./workspace-app-routes.ts";
import { cliStateDirectory } from "./completion.ts";
import type { CliRuntime } from "./context.ts";
import { CliOutputWriter } from "./output.ts";

const root = buildRouteMap({
  docs: {
    brief: "Sigo CLI",
    fullDescription:
      "Run any command with --json to get versioned output. Run sigo without arguments for a local overview.",
    hideRoute: { start: true, unlink: true, overview: true },
  },
  routes: {
    login,
    whoami,
    logout,
    terminal,
    space,
    workspace,
    task,
    document,
    project,
    agent,
    api,
    inbox,
    computer,
    unlink,
    status,
    doctor,
    version,
    update,
    completion,
    overview,
    open,
    daemon,
    start: foreground,
    device,
    chat,
  },
});

const app = buildApplication(root, {
  name: "sigo",
  scanner: { caseStyle: "allow-kebab-for-camel", allowArgumentEscapeSequence: true },
  localization: {
    text: {
      ...text_en,
      noCommandRegisteredForInput({ input, corrections }) {
        const names = corrections.map((name) => name.replaceAll("`", ""));
        return `Unknown command: ${input}.${names.length ? ` Did you mean ${names.join(" or ")}?` : ""}`;
      },
    },
  },
});

export async function runCli(args: readonly string[], runtime: CliRuntime): Promise<number> {
  if (process.env.NO_COLOR !== undefined) delete process.env.FORCE_COLOR;
  const separator = args.indexOf("--");
  const options = separator === -1 ? args : args.slice(0, separator);
  const output = new CliOutputWriter(options.includes("--json"));
  const inputs = options.filter((arg) => arg !== "--json");
  if (separator !== -1) inputs.push(...args.slice(separator));
  const acceptsToken = inputs[0] === "login" || (inputs[0] === "computer" && inputs[1] === "link");
  if (!inputs.length) inputs.push("overview");
  else if (inputs[0] === "help") inputs.splice(0, 1, "--help");
  else if (inputs[0] === "device" || inputs[0] === "devices") {
    inputs[0] = "device";
    if (inputs.length === 1) inputs.push("list");
  } else if (acceptsToken) {
    // Stricli options take a value or are Boolean. Preserve the valueless --token spelling for stdin.
    for (let index = 1; index < inputs.length; index++) {
      const flag = inputs[index];
      const next = inputs[index + 1];
      if (flag === "--token=" || (flag === "--token" && (!next || next.startsWith("-"))))
        inputs[index] = "--token-stdin";
    }
  }

  let help = "";
  let errors = "";
  const streams: StricliProcess = {
    // Framework output is buffered so its help and usage messages use the same envelope as commands.
    stdout: {
      write: (chunk) => {
        help += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        errors += chunk;
      },
    },
    env: process.env,
  };
  await run(app, inputs, {
    process: streams,
    output,
    stateDirectory: cliStateDirectory(),
    runtime,
  });
  if (streams.exitCode === ExitCode.Success && help) {
    await output.result({ type: "help", text: help.trimEnd() }, help, true);
  } else if (
    streams.exitCode === ExitCode.UnknownCommand ||
    streams.exitCode === ExitCode.InvalidArgument
  ) {
    const message = acceptsToken
      ? "Invalid sign-in arguments. Use --token with a value or on its own to read stdin."
      : inputs[0] === "api"
        ? "Invalid API arguments. Pipe a JSON value to sigo api <procedure>."
        : errors.trim();
    return output.failure({ code: "usage", message, next: "sigo --help" });
  } else if (typeof streams.exitCode !== "number" || streams.exitCode < 0) {
    return output.failure({
      code: "failed",
      message: "Could not load the command.",
      next: "sigo --help",
    });
  }
  return streams.exitCode;
}
