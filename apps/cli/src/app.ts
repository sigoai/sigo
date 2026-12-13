import {
  buildApplication,
  buildCommand,
  buildChoiceParser,
  buildRouteMap,
  ExitCode,
  run,
  text_en,
  type BaseArgs,
  type BaseFlags,
  type Command,
  type StricliProcess,
  type TypedCommandParameters,
} from "@stricli/core";

import type { AgentReplyFlags, AgentWaitFlags } from "./agent-command.ts";
import { completionShells, type CompletionShell } from "./completion-scripts.ts";
import { cliStateDirectory } from "./completion.ts";
import type { CliContext, CliRuntime } from "./context.ts";
import type { DaemonAction } from "./daemon-service.ts";
import { CliFailure, CliOutputWriter } from "./output.ts";
import type { WebFlags } from "./resource-web.ts";
import type { TaskFlags } from "./task-command.ts";
import type { WorkspaceFlags } from "./workspace-command.ts";
import type { DocumentCreateFlags, DocumentEditFlags } from "./workspace-document-command.ts";
import type { ProjectFields } from "./workspace-project-command.ts";
import type { TaskFields, TaskWriteFlags } from "./workspace-task-write.ts";

type NoFlags = Record<string, never>;

function command<F extends BaseFlags, A extends BaseArgs = []>(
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

const textFlag = (brief: string) => ({ kind: "parsed", parse: String, brief }) as const;
const computerArgument = {
  ...textFlag("Computer name, ID, or unique prefix."),
  placeholder: "computer",
  optional: true,
} as const;
const yes = {
  kind: "boolean",
  default: false,
  brief: "Confirm this operation when prompted or running without a terminal.",
} as const;
const web = {
  kind: "boolean",
  default: false,
  brief: "Open the selected resource in a browser.",
} as const;
const foreground = command<NoFlags>(
  "Start the Host daemon in the foreground.",
  () => import("./foreground.ts").then((module) => module.foreground),
  { flags: {} },
);
function daemonCommand(action: DaemonAction, brief: string): Command<CliContext> {
  return command<NoFlags>(
    brief,
    async () => {
      const { manageDaemon } = await import("./daemon-service.ts");
      return (context) => manageDaemon(context, action);
    },
    { flags: {} },
  );
}

const computerFlag = {
  ...textFlag("Computer name, ID, or unique prefix."),
  optional: true,
} as const;
const device = buildRouteMap({
  docs: { brief: "Manage devices that can access this computer." },
  routes: {
    list: command<{ computer: string | undefined }>(
      "List trusted devices, pending requests, and revoked devices.",
      () => import("./devices.ts").then((module) => module.listDevices),
      { flags: { computer: computerFlag } },
    ),
    confirm: deviceCommand("confirm", "Confirm a trusted device."),
    revoke: deviceCommand("revoke", "End this device's access and active sessions."),
    restore: deviceCommand("restore", "Allow a revoked or denied device to connect again."),
    approve: deviceCommand(
      "approve",
      "Approve a pending device after matching its verification code.",
    ),
    deny: deviceCommand("deny", "Deny a pending device and prevent it from connecting again."),
    approval: command<{ yes: boolean }, ["on" | "off"]>(
      "Set whether new devices require approval.",
      () => import("./devices.ts").then((module) => module.changePolicy),
      {
        flags: { yes },
        positional: {
          kind: "tuple",
          parameters: [{ parse: buildChoiceParser(["on", "off"]), brief: "Approval policy." }],
        },
      },
    ),
  },
});

function deviceCommand(
  action: "confirm" | "revoke" | "restore" | "approve" | "deny",
  brief: string,
): Command<CliContext> {
  return command<{ yes: boolean; computer: string | undefined }, [string?]>(
    brief,
    async () => {
      const { changeDevice } = await import("./devices.ts");
      return (context, flags, target) => changeDevice(context, action, target, flags);
    },
    {
      flags: { yes, computer: computerFlag },
      positional: {
        kind: "tuple",
        parameters: [
          { ...textFlag("Device ID or unique prefix."), placeholder: "device", optional: true },
        ],
      },
    },
  );
}

const tokenFlags = {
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

const workspaceFlag = { ...textFlag("Workspace key, name or ID."), optional: true } as const;
const workspaceTarget = {
  kind: "tuple",
  parameters: [{ ...workspaceFlag, placeholder: "workspace" }],
} as const;

const workspace = buildRouteMap({
  docs: { brief: "Browse Workspaces and select a default." },
  routes: {
    list: command<NoFlags>(
      "List Workspaces from the local replica.",
      () => import("./workspace-command.ts").then((module) => module.workspaceList),
      { flags: {} },
    ),
    use: command<{ workspace: string | undefined }, [string?]>(
      "Save the default Workspace.",
      () => import("./workspace-command.ts").then((module) => module.workspaceUse),
      { flags: { workspace: workspaceFlag }, positional: workspaceTarget },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Show Workspace details from the local replica.",
      () => import("./workspace-command.ts").then((module) => module.workspaceView),
      { flags: { workspace: workspaceFlag, web }, positional: workspaceTarget },
    ),
  },
});

const taskArgument = { ...textFlag("Task number, such as PAY-41."), placeholder: "task" } as const;
const workspaceWriteFlags = {
  workspace: workspaceFlag,
  noWait: {
    kind: "boolean",
    default: false,
    brief: "Queue the write without waiting for the Service.",
  },
} as const;
const taskFields = {
  ...workspaceWriteFlags,
  status: { ...textFlag("Status name or ID."), optional: true },
  priority: { ...textFlag("Task priority."), optional: true },
  owner: { ...textFlag("Owner account ID, or unassigned."), optional: true },
  dueDate: { ...textFlag("Due date in YYYY-MM-DD format, or none."), optional: true },
} as const;

const task = buildRouteMap({
  docs: { brief: "Read and write Workspace Tasks." },
  routes: {
    list: command<TaskFlags>(
      "List Tasks from the local replica.",
      () => import("./task-command.ts").then((module) => module.taskList),
      {
        flags: {
          workspace: workspaceFlag,
          status: { ...textFlag("Status name or ID."), optional: true },
          priority: { ...textFlag("Task priority."), optional: true },
          owner: { ...textFlag("Owner account ID, me, or unassigned."), optional: true },
          search: { ...textFlag("Search Task numbers, titles and descriptions."), optional: true },
        },
      },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Show a Task by its number, such as PAY-41.",
      () => import("./task-command.ts").then((module) => module.taskView),
      {
        flags: { workspace: workspaceFlag, web },
        positional: {
          kind: "tuple",
          parameters: [{ ...taskArgument, optional: true }],
        },
      },
    ),
    create: command<TaskFields, [string]>(
      "Create a Task in a Workspace.",
      () => import("./workspace-task-write.ts").then((module) => module.createTask),
      {
        flags: taskFields,
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Task title."), placeholder: "title" }],
        },
      },
    ),
    edit: command<TaskFields & { title: string | undefined }, [string]>(
      "Edit Task fields.",
      () => import("./workspace-task-write.ts").then((module) => module.editTask),
      {
        flags: { ...taskFields, title: { ...textFlag("New Task title."), optional: true } },
        positional: { kind: "tuple", parameters: [taskArgument] },
      },
    ),
    close: command<TaskWriteFlags, [string]>(
      "Move a Task to a completed status.",
      () => import("./workspace-task-write.ts").then((module) => module.closeTask),
      { flags: workspaceWriteFlags, positional: { kind: "tuple", parameters: [taskArgument] } },
    ),
    comment: command<TaskWriteFlags, [string, string]>(
      "Post a comment on a Task.",
      () => import("./workspace-task-write.ts").then((module) => module.commentTask),
      {
        flags: workspaceWriteFlags,
        positional: {
          kind: "tuple",
          parameters: [taskArgument, { ...textFlag("Comment text."), placeholder: "text" }],
        },
      },
    ),
  },
});

const documentArgument = {
  ...textFlag("Document ID or unique title."),
  placeholder: "document",
} as const;
const documentTarget = { kind: "tuple", parameters: [documentArgument] } as const;
const document = buildRouteMap({
  docs: { brief: "Read and edit Workspace Documents." },
  routes: {
    list: command<WorkspaceFlags>(
      "List Documents in a Workspace.",
      () => import("./workspace-document-command.ts").then((module) => module.documentList),
      { flags: { workspace: workspaceFlag } },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Print a Document as Markdown.",
      () => import("./workspace-document-command.ts").then((module) => module.documentView),
      {
        flags: { workspace: workspaceFlag, web },
        positional: { kind: "tuple", parameters: [{ ...documentArgument, optional: true }] },
      },
    ),
    create: command<DocumentCreateFlags, [string]>(
      "Create an empty Document.",
      () => import("./workspace-document-command.ts").then((module) => module.documentCreate),
      {
        flags: {
          ...workspaceWriteFlags,
          parent: { ...textFlag("Parent Document ID or unique title."), optional: true },
        },
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Document title."), placeholder: "title" }],
        },
      },
    ),
    edit: command<DocumentEditFlags, [string]>(
      "Edit the Document in your editor or read Markdown from standard input.",
      () => import("./workspace-document-command.ts").then((module) => module.documentEdit),
      {
        flags: {
          workspace: workspaceFlag,
          stdin: {
            kind: "boolean",
            default: false,
            brief: "Read the Markdown from standard input.",
          },
        },
        positional: documentTarget,
      },
    ),
  },
});

const projectArgument = {
  ...textFlag("Project name, ID, or short reference."),
  placeholder: "project",
} as const;
const projectFields = {
  ...workspaceWriteFlags,
  summary: { ...textFlag("One-line Project summary."), optional: true },
  icon: { ...textFlag("Project icon name, or none."), optional: true },
  color: { ...textFlag("Project color token (tile-1 to tile-4)."), optional: true },
  status: {
    ...textFlag("Backlog, Planned, In progress, Paused, Completed, or Canceled."),
    optional: true,
  },
  lead: { ...textFlag("Lead Account ID, or none."), optional: true },
  targetDate: { ...textFlag("Target date in YYYY-MM-DD format, or none."), optional: true },
  repository: {
    ...textFlag("Comma-separated Git remotes, or none. The first remote is the default."),
    optional: true,
  },
} as const;
const project = buildRouteMap({
  docs: { brief: "Read and write Workspace Projects." },
  routes: {
    list: command<WorkspaceFlags>(
      "List Projects from the local replica.",
      () => import("./workspace-project-command.ts").then((module) => module.projectList),
      { flags: { workspace: workspaceFlag } },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Show a Project and its Markdown brief.",
      () => import("./workspace-project-command.ts").then((module) => module.projectView),
      {
        flags: { workspace: workspaceFlag, web },
        positional: { kind: "tuple", parameters: [{ ...projectArgument, optional: true }] },
      },
    ),
    create: command<ProjectFields, [string]>(
      "Create a Project in a Workspace.",
      () => import("./workspace-project-command.ts").then((module) => module.projectCreate),
      {
        flags: projectFields,
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Project name."), placeholder: "name" }],
        },
      },
    ),
    edit: command<ProjectFields & { name: string | undefined }, [string]>(
      "Edit a Project's metadata.",
      () => import("./workspace-project-command.ts").then((module) => module.projectEdit),
      {
        flags: { ...projectFields, name: { ...textFlag("New Project name."), optional: true } },
        positional: { kind: "tuple", parameters: [projectArgument] },
      },
    ),
    delete: command<WorkspaceFlags & { noWait: boolean; yes: boolean }, [string]>(
      "Delete a Project. It can be restored for 30 days.",
      () => import("./workspace-project-command.ts").then((module) => module.projectDelete),
      {
        flags: { ...workspaceWriteFlags, yes },
        positional: { kind: "tuple", parameters: [projectArgument] },
      },
    ),
    restore: command<WorkspaceFlags & { noWait: boolean }, [string]>(
      "Restore a deleted Project.",
      () => import("./workspace-project-command.ts").then((module) => module.projectRestore),
      {
        flags: workspaceWriteFlags,
        positional: { kind: "tuple", parameters: [projectArgument] },
      },
    ),
  },
});

const terminal = buildRouteMap({
  docs: { brief: "Read and control Terminals across Computers." },
  routes: {
    list: command<{ computer: string | undefined }>(
      "List Terminals, including Remote machines.",
      () => import("./workbench-command.ts").then((module) => module.listTerminals),
      { flags: { computer: computerFlag } },
    ),
    attach: command<NoFlags, [string?]>(
      "Attach to a Terminal. Type to take control.",
      () => import("./terminal-attach-command.ts").then((module) => module.attachTerminal),
      {
        flags: {},
        positional: {
          kind: "tuple",
          parameters: [
            {
              ...textFlag("Terminal reference: computer[:target]/space/tab.pane."),
              placeholder: "reference",
              optional: true,
            },
          ],
        },
      },
    ),
    view: command<WebFlags, [string?]>(
      "Print the current Terminal screen.",
      () => import("./workbench-command.ts").then((module) => module.viewTerminal),
      {
        flags: { web },
        positional: {
          kind: "tuple",
          parameters: [
            {
              ...textFlag("Terminal reference: computer[:target]/space/tab.pane."),
              placeholder: "reference",
              optional: true,
            },
          ],
        },
      },
    ),
    send: command<NoFlags, [string, string]>(
      "Send exact text to a Terminal.",
      () => import("./terminal-write.ts").then((module) => module.sendTerminal),
      {
        flags: {},
        positional: {
          kind: "tuple",
          parameters: [
            {
              ...textFlag("Terminal reference from sigo terminal list."),
              placeholder: "reference",
            },
            {
              ...textFlag("Text to send, including only explicitly supplied line endings."),
              placeholder: "text",
            },
          ],
        },
      },
    ),
    exec: command<NoFlags, string[]>(
      "Execute a program in a Terminal's working directory.",
      () => import("./terminal-write.ts").then((module) => module.execTerminal),
      {
        flags: {},
        positional: {
          kind: "array",
          minimum: 2,
          parameter: {
            ...textFlag(
              "Terminal reference followed by the executable and its arguments. Use -- before program flags.",
            ),
            placeholder: "reference -- program [arguments]",
          },
        },
      },
    ),
  },
});

const space = buildRouteMap({
  docs: { brief: "List and open Spaces across Computers." },
  routes: {
    list: command<{ computer: string | undefined }>(
      "List Spaces, including Remote machines.",
      () => import("./workbench-command.ts").then((module) => module.listSpaces),
      { flags: { computer: computerFlag } },
    ),
    open: command<{ print: boolean } & WebFlags, [string?]>(
      "Open a Space in the workbench.",
      () => import("./workbench-command.ts").then((module) => module.openSpace),
      {
        flags: {
          web,
          print: {
            kind: "boolean",
            default: false,
            brief: "Print the link without opening a browser.",
          },
        },
        positional: {
          kind: "tuple",
          parameters: [
            {
              ...textFlag("Space reference: computer[:target]/space."),
              placeholder: "reference",
              optional: true,
            },
          ],
        },
      },
    ),
  },
});

const agentArgument = {
  ...textFlag("Agent name, ID, unique prefix, or full pane reference."),
  placeholder: "agent",
  optional: true,
} as const;

const agent = buildRouteMap({
  docs: { brief: "Follow and answer agents." },
  routes: {
    list: command<{ computer: string | undefined }>(
      "List agents and their latest state.",
      () => import("./agent-command.ts").then((module) => module.listAgents),
      { flags: { computer: computerFlag } },
    ),
    view: command<{ computer: string | undefined } & WebFlags, [string?]>(
      "Show an agent's state and current Request.",
      () => import("./agent-command.ts").then((module) => module.viewAgent),
      {
        flags: { computer: computerFlag, web },
        positional: { kind: "tuple", parameters: [agentArgument] },
      },
    ),
    reply: command<AgentReplyFlags, [string?, string?]>(
      "Answer an agent's current Request.",
      () => import("./agent-command.ts").then((module) => module.replyAgent),
      {
        flags: {
          computer: computerFlag,
          text: { ...textFlag("One line of reply text."), optional: true },
          key: {
            ...textFlag("Send a Quick reply key (1-9, enter, or esc)."),
            optional: true,
          },
        },
        positional: {
          kind: "tuple",
          parameters: [
            agentArgument,
            { ...textFlag("One line of reply text."), placeholder: "text", optional: true },
          ],
        },
      },
    ),
    stop: command<{ computer: string | undefined; yes: boolean }, [string?]>(
      "Stop an agent's current turn.",
      () => import("./agent-command.ts").then((module) => module.stopAgent),
      {
        flags: { computer: computerFlag, yes },
        positional: { kind: "tuple", parameters: [agentArgument] },
      },
    ),
    wait: command<AgentWaitFlags, [string?]>(
      "Follow an agent until it reports Done.",
      () => import("./agent-command.ts").then((module) => module.waitAgent),
      {
        flags: {
          computer: computerFlag,
          until: {
            kind: "parsed",
            parse: buildChoiceParser(["done"]),
            brief: "State to wait for.",
          },
          timeout: { ...textFlag("Maximum wait in seconds. Default is 300."), default: "300" },
        },
        positional: { kind: "tuple", parameters: [agentArgument] },
      },
    ),
  },
});

const root = buildRouteMap({
  docs: {
    brief: "Sigo CLI",
    fullDescription:
      "Run any command with --json to get versioned output. Run sigo without arguments for a local overview.",
    hideRoute: { start: true, unlink: true, overview: true },
  },
  routes: {
    login: command<{ token: string | undefined; tokenStdin: boolean; noBrowser: boolean }>(
      "Sign in to your Sigo account.",
      () => import("./account.ts").then((module) => module.login),
      {
        flags: {
          ...tokenFlags,
          noBrowser: {
            kind: "boolean",
            default: false,
            brief: "Print the sign-in URL without opening a browser.",
          },
        },
      },
    ),
    whoami: command<NoFlags>(
      "Show the effective Sigo account.",
      () => import("./account.ts").then((module) => module.whoami),
      { flags: {} },
    ),
    logout: command<NoFlags>(
      "Clear the stored Sigo account credential.",
      () => import("./account.ts").then((module) => module.logout),
      { flags: {} },
    ),
    terminal,
    space,
    workspace,
    task,
    document,
    project,
    agent,
    api: command<{ yes: boolean }, [string]>(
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
    ),
    inbox: command<{ computer: string | undefined }>(
      "List agents that need you across Computers.",
      () => import("./agent-command.ts").then((module) => module.inbox),
      { flags: { computer: computerFlag } },
    ),
    computer: buildRouteMap({
      docs: { brief: "Manage Computers linked to your account." },
      routes: {
        list: command<NoFlags>(
          "List Computers linked to your account and their online status.",
          () => import("./computers.ts").then((module) => module.listComputers),
          { flags: {} },
        ),
        view: command<WebFlags, [string?]>(
          "Show the account link and online status of a Computer.",
          () => import("./computers.ts").then((module) => module.viewComputer),
          {
            flags: { web },
            positional: {
              kind: "tuple",
              parameters: [computerArgument],
            },
          },
        ),
        connect: command<NoFlags, [string]>(
          "Connect to another Computer through the Relay.",
          () => import("./computers.ts").then((module) => module.connectComputer),
          {
            flags: {},
            positional: { kind: "tuple", parameters: [{ ...computerArgument, optional: false }] },
          },
        ),
        update: command<NoFlags, [string]>(
          "Request a signed runtime update on another Computer.",
          () => import("./computers.ts").then((module) => module.updateComputer),
          {
            flags: {},
            positional: { kind: "tuple", parameters: [{ ...computerArgument, optional: false }] },
          },
        ),
        rename: command<NoFlags, [string, string?]>(
          "Rename this Computer, or pass a Computer reference followed by its new name.",
          () => import("./computers.ts").then((module) => module.renameComputer),
          {
            flags: {},
            positional: {
              kind: "tuple",
              parameters: [
                {
                  ...textFlag("New name, or Computer reference when followed by a new name."),
                  placeholder: "computer-or-name",
                },
                { ...textFlag("New Computer name."), placeholder: "name", optional: true },
              ],
            },
          },
        ),
        unlink: command<{ yes: boolean }, [string?]>(
          "Unlink a Computer from your account.",
          () => import("./computers.ts").then((module) => module.unlinkComputer),
          {
            flags: { yes },
            positional: { kind: "tuple", parameters: [computerArgument] },
          },
        ),
        link: command<{ token: string | undefined; tokenStdin: boolean; deviceCode: boolean }>(
          "Link this computer to an account.",
          () => import("./computer-link.ts").then((module) => module.linkComputer),
          {
            flags: {
              ...tokenFlags,
              deviceCode: {
                kind: "boolean",
                default: false,
                brief: "Link by confirming a Device code in another browser or phone.",
              },
            },
          },
        ),
      },
    }),
    unlink: command<{ yes: boolean }>(
      "Unlink this computer from its account.",
      () => import("./computer-link.ts").then((module) => module.unlink),
      { flags: { yes } },
    ),
    status: command<NoFlags>(
      "Show the computer's account link and Host daemon status.",
      () => import("./local.ts").then((module) => module.status),
      { flags: {} },
    ),
    doctor: command<{ offline: boolean }>(
      "Diagnose the Host daemon and this computer's connections.",
      () => import("./doctor.ts").then((module) => module.doctor),
      {
        flags: {
          offline: {
            kind: "boolean",
            default: false,
            brief: "Skip requests to the Service.",
          },
        },
      },
    ),
    version: command<NoFlags>(
      "Print this Sigo build's version.",
      () => import("./version-command.ts").then((module) => module.versionCommand),
      { flags: {} },
    ),
    update: command<{ bootstrap: boolean; installCommand: boolean; binDir: string | undefined }>(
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
    ),
    completion: command<NoFlags, [CompletionShell]>(
      "Print a shell completion script.",
      () => import("./completion-scripts.ts").then((module) => module.installCompletion),
      {
        flags: {},
        positional: {
          kind: "tuple",
          parameters: [{ parse: buildChoiceParser(completionShells), brief: "Shell name." }],
        },
      },
    ),
    overview: command<NoFlags>(
      "Show the local computer using cached state.",
      () => import("./local.ts").then((module) => module.overview),
      { flags: {} },
    ),
    open: command<{ print: boolean }>(
      "Open the local workbench in a browser.",
      () => import("./local.ts").then((module) => module.open),
      {
        flags: {
          print: {
            kind: "boolean",
            default: false,
            brief: "Print the link without opening a browser.",
          },
        },
      },
    ),
    daemon: buildRouteMap({
      docs: { brief: "Manage the local Host daemon." },
      routes: {
        run: foreground,
        install: daemonCommand("install", "Register and start the Host daemon as a user service."),
        uninstall: daemonCommand("uninstall", "Stop and remove the Host daemon user service."),
        start: daemonCommand("start", "Start the installed Host daemon service."),
        stop: daemonCommand("stop", "Stop the installed Host daemon service."),
        restart: daemonCommand("restart", "Restart the installed Host daemon service."),
        status: daemonCommand("status", "Show the Host daemon service status."),
        logs: daemonCommand("logs", "Show the latest Host daemon service logs."),
      },
    }),
    start: foreground,
    device,
    chat: command<
      { executable: string; bridges: string | undefined; conversation: string | undefined },
      [string]
    >(
      "Start a terminal agent with Sigo Chat.",
      () => import("./chat.ts").then((module) => module.chat),
      {
        flags: {
          executable: textFlag("Absolute provider executable path."),
          bridges: { ...textFlag("Chat bridge socket directory."), optional: true },
          conversation: { ...textFlag("Existing conversation ID."), optional: true },
        },
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Agent name."), placeholder: "agent" }],
        },
      },
    ),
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
