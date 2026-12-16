import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";

import { chatLaunch, type ChatHook } from "@sigo/conversations/contract";
import {
  claudePermissionPath,
  claudePermissionSettings,
  codexChatHookArgs,
} from "@sigo/conversations/server";
import type { CoreSession } from "@sigo/environment/server";
import type { AgentPreset, AgentAvailability } from "@sigo/layout/contract";
import { targetLoginArgv, type TerminalLauncher } from "@sigo/layout/server";
import type { HostRuntime, HostRuntimeId, LoginShellPort } from "@sigo/model-access/server";
import { CHAT_BRIDGE_LABEL, CLAUDE_CHAT_LABEL, CODEX_CHAT_LABEL } from "@sigo/terminals/contract";

import type { LocalHostRuntimes, WorkbenchOptions } from "./workbench-contract.ts";

/** Create-menu availability, login shells, and Chat-aware agent launches. */
export const PRESET_RUNTIMES: Record<AgentPreset, HostRuntimeId> = {
  claude: "claude-code",
  codex: "codex",
  opencode: "opencode",
  antigravity: "antigravity",
};

/** Create menu availability: an agent found is available, signed in or not, since its terminal is where it signs in. */
export function availabilityOf(runtimes: readonly HostRuntime[]): AgentAvailability {
  const of = (preset: AgentPreset) => {
    const runtime = runtimes.find(({ id }) => id === PRESET_RUNTIMES[preset]);
    return runtime && runtime.status !== "not_found" ? "available" : "missing";
  };
  return {
    claude: of("claude"),
    codex: of("codex"),
    opencode: of("opencode"),
    antigravity: of("antigravity"),
  };
}

/** A core's login shell over `machine.exec`, which a remote machine target runs on that machine. */
export function coreLoginShell(
  core: Pick<CoreSession, "exec">,
  signal: AbortSignal,
): LoginShellPort {
  return {
    async run(command) {
      const result = await core
        .exec({ argv: targetLoginArgv(command), cwd: null, timeoutSeconds: 8 }, signal)
        .catch(() => undefined);
      if (!result || result.code !== 0 || result.timedOut || result.truncated) return undefined;
      return result.stdout.toString("utf8");
    },
  };
}

/** The Chat bridge's agent path: the latest discovery, or a new one when that found none. */
export async function bridgeExecutable(
  hostRuntimes: LocalHostRuntimes,
  runtime: HostRuntimeId,
): Promise<string | undefined> {
  const known = hostRuntimes.executable(runtime);
  if (known) return known;
  const runtimes = await hostRuntimes.refresh();
  return runtimes?.find(({ id }) => id === runtime)?.executablePath;
}

/**
 * Launches agents from the create menu with a Chat source (ADR-0012), on this computer only, since Chat reads local
 * files and sockets: Codex with the hook that names its conversation, labelled with the token the hook reports under;
 * Claude Code with the hook that reports its permission requests (decision 0141), labelled the same way; Antigravity
 * as the Chat bridge (`sigo chat agy`), which drives `agy acp` and serves the conversation itself.
 * shortcut: Codex report files stay after Codex exits (a few hundred bytes each); sweep old ones if the folder grows.
 */
export function withAgentChat(
  launcher: TerminalLauncher,
  {
    codexReports: reports,
    chatBridge,
    hostRuntimes,
  }: Pick<WorkbenchOptions, "codexReports" | "chatBridge" | "hostRuntimes">,
  machine: unknown,
): TerminalLauncher {
  if (machine) return launcher;
  return {
    ...launcher,
    async agentLaunch(preset, cwd) {
      const agent = chatLaunch(PRESET_RUNTIMES[preset]);
      // The bridge starts its agent by the path discovery found, never by command name; not found, the agent launches
      // plain.
      const executable =
        agent?.source === "bridge" && chatBridge && hostRuntimes
          ? await bridgeExecutable(hostRuntimes, agent.runtime)
          : undefined;
      if (agent && chatBridge && executable) {
        // A new id per terminal: the bridge records its conversation under it, and reopens it when the terminal's
        // command runs again (a rerun or a restore).
        const program = [
          ...chatBridge.command,
          agent.app,
          "--executable",
          executable,
          "--bridges",
          chatBridge.folder,
          "--conversation",
          randomUUID(),
        ];
        return { program, args: [], labels: { [CHAT_BRIDGE_LABEL]: agent.app } };
      }
      if (!agent?.hook) return launcher.agentLaunch?.(preset, cwd);
      // Claude Code keeps its own launch (Sigo's status line) with the hook joined to it.
      const own = agent.hook === "claude" ? await launcher.agentLaunch?.(preset, cwd) : undefined;
      if (!reports || own?.program) return own;
      const hook = await agentChatHook(agent.hook, reports, own?.args);
      return hook ? { args: hook.args, labels: { ...own?.labels, ...hook.labels } } : own;
    },
  };
}

/**
 * The hook that gives an agent's terminal a Chat source, joined to its own `args`, and the label naming the token
 * it reports under: Codex's names its conversation (ADR-0012), Claude Code's reports its permission requests
 * (decision 0141). Undefined when `reports` cannot be written to safely. Bot runs launch with it too.
 */
export async function agentChatHook(
  agent: ChatHook,
  reports: string,
  own: readonly string[] = [],
): Promise<
  { readonly args: readonly string[]; readonly labels: Record<string, string> } | undefined
> {
  const token = randomUUID();
  const claudePath = agent === "claude" ? claudePermissionPath(reports, token) : undefined;
  const codexHook =
    agent === "codex" ? codexChatHookArgs(join(reports, `${token}.json`)) : undefined;
  const args = claudePath
    ? claudePermissionSettings(own, claudePath)
    : codexHook && [...own, ...codexHook];
  if (!args) return undefined;
  await mkdir(reports, { recursive: true, mode: 0o700 });
  return { args, labels: { [agent === "claude" ? CLAUDE_CHAT_LABEL : CODEX_CHAT_LABEL]: token } };
}

/** Environment user's login shell and home directory: new terminals wrap `[shell, "-l", "-c", command]`, and repo-less Spaces open in home. */
export function loginShell(): string {
  try {
    const { shell } = userInfo();
    if (shell) return shell;
  } catch {
    // Some system accounts have no passwd entry; fall back to environment variables.
  }
  return process.env.SHELL || "/bin/sh";
}
