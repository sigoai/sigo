import { buildChoiceParser, buildRouteMap } from "@stricli/core";

import type { AgentReplyFlags, AgentWaitFlags } from "./agent-command.ts";
import { command, computerFlag, textFlag, web, yes, type NoFlags } from "./app-common.ts";
import type { WebFlags } from "./resource-web.ts";

export const terminal = buildRouteMap({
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

export const space = buildRouteMap({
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

export const agent = buildRouteMap({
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

export const inbox = command<{ computer: string | undefined }>(
  "List agents that need you across Computers.",
  () => import("./agent-command.ts").then((module) => module.inbox),
  { flags: { computer: computerFlag } },
);
