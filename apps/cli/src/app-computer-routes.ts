import { buildChoiceParser, buildRouteMap, type Command } from "@stricli/core";

import {
  command,
  computerArgument,
  computerFlag,
  textFlag,
  tokenFlags,
  web,
  yes,
  type NoFlags,
} from "./app-common.ts";
import type { CliContext } from "./context.ts";
import type { DaemonAction } from "./daemon-service.ts";
import type { WebFlags } from "./resource-web.ts";

export const foreground = command<NoFlags>(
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

export const device = buildRouteMap({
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

export const computer = buildRouteMap({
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
});

export const unlink = command<{ yes: boolean }>(
  "Unlink this computer from its account.",
  () => import("./computer-link.ts").then((module) => module.unlink),
  { flags: { yes } },
);

export const status = command<NoFlags>(
  "Show the computer's account link and Host daemon status.",
  () => import("./local.ts").then((module) => module.status),
  { flags: {} },
);

export const doctor = command<{ offline: boolean }>(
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
);

export const overview = command<NoFlags>(
  "Show the local computer using cached state.",
  () => import("./local.ts").then((module) => module.overview),
  { flags: {} },
);

export const open = command<{ print: boolean }>(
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
);

export const daemon = buildRouteMap({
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
});

export const chat = command<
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
);
