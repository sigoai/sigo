import { environmentHello, terminalBrowserPath } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  MAX_AGENT_WAIT_MS,
  agentCallTimeout,
  agentReplyInputSchema,
  type AgentCall,
  type AgentOperation,
  type AgentRecord,
  type CliAgentEntry,
} from "@sigo/host-daemon/cli-agent-contract";
import { NativeAgentUnavailable, requestNativeAgent } from "@sigo/host-daemon/protocol-client";

import cli from "../package.json" with { type: "json" };
import type { AgentRow } from "./agent-output.ts";
import { saveRemoteAgentNames, type CachedRemoteAgent } from "./completion-cache.ts";
import { rejectRemoteComputer, requireRemoteRouting } from "./computers.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import type { ReferenceComputer } from "./reference.ts";
import { openResourceWeb, type WebFlags } from "./resource-web.ts";
import { table } from "./table.ts";
import {
  readWorkbenchCatalog,
  requireWorkbenchReference,
  type WorkbenchCatalog,
} from "./workbench-catalog.ts";

type ComputerFlags = {
  computer: string | undefined;
};

export type AgentReplyFlags = ComputerFlags & {
  text: string | undefined;
  key: string | undefined;
};

export type AgentWaitFlags = ComputerFlags & {
  until: "done";
  timeout: string;
};

const states = {
  blocked: "Needs you",
  working: "In progress",
  done: "Done",
  idle: "Idle",
  error: "Error",
} as const;

function display(value: string): string {
  return value.replaceAll(referenceControlCharacters, " ");
}

function stateOf(entry: CliAgentEntry): AgentRow["state"] {
  return entry.state === null ? "Idle" : states[entry.state];
}

function keyOf(computerId: string, targetId: string, address: string) {
  return JSON.stringify([computerId, targetId, address]);
}

function entryKey(entry: CliAgentEntry): string {
  const { environmentId, coreId, address } = entry.reference;
  return keyOf(environmentId, coreId, address);
}

export function agentFailure(record: Extract<AgentRecord, { kind: "agent_error" }>): CliFailure {
  switch (record.code) {
    case "core_unavailable":
      return new CliFailure("computer_offline", "The agent's core is unavailable.", "sigo status");
    case "agent_gone":
      return new CliFailure(
        "failed",
        "The selected agent is no longer available.",
        "sigo agent list",
      );
    case "agent_changed":
      return new CliFailure(
        "failed",
        "The selected agent changed before it could be stopped.",
        "sigo agent list",
      );
    case "not_stopped":
      return new CliFailure(
        "failed",
        "The agent did not confirm that its turn stopped.",
        "sigo agent view",
      );
    case "outcome_unknown":
      return new CliFailure(
        "failed",
        "The Computer could not confirm the outcome.",
        "Check the agent before attempting another reply or stop.",
      );
    case "wait_timeout":
      return new CliFailure(
        "wait_timeout",
        "Timed out waiting for the agent to finish.",
        "sigo agent view",
      );
  }
}

function routeAgent(
  { account, computers }: WorkbenchCatalog,
  computerId: string,
  operation: AgentOperation,
): AgentCall {
  const computer = computers.find(({ id }) => id === computerId);
  if (computer?.local) return { scope: "owner", operation };
  if (!computer?.entry || !account)
    throw new CliFailure("sign_in_required", "Sign in to reach another Computer.", "sigo login");
  if (!computer.entry.computer.online)
    throw new CliFailure(
      "computer_offline",
      "The selected Computer is offline.",
      "sigo computer list",
    );
  return { scope: "remote", target: requireRemoteRouting(account, computer.entry), operation };
}

async function requestAgent(
  context: CliContext,
  catalog: WorkbenchCatalog,
  computerId: string,
  operation: AgentOperation,
  onRecord: (record: Extract<AgentRecord, { kind: "agent" }>) => void = () => undefined,
  cancel?: AbortSignal,
): Promise<Exclude<AgentRecord, { kind: "agent" }>> {
  const call = routeAgent(catalog, computerId, operation);
  const timeout = AbortSignal.timeout(agentCallTimeout(call));
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  let final: Exclude<AgentRecord, { kind: "agent" }> | undefined;
  try {
    await requestNativeAgent(
      context.stateDirectory,
      environmentHello(context.runtime.release?.version ?? cli.version),
      call,
      signal,
      (record) => {
        if (record.kind === "agent") {
          if (record.entry.reference.environmentId !== computerId)
            throw new Error("Agent response belongs to another Computer.");
          onRecord(record);
          return;
        }
        if (record.kind === "done" && record.entry.reference.environmentId !== computerId)
          throw new Error("Agent response belongs to another Computer.");
        final = record;
        return false;
      },
    );
  } catch (error: unknown) {
    if (error instanceof NativeAgentUnavailable || error instanceof EnvironmentUpdateRequired)
      throw new CliFailure(
        "failed",
        "The local Computer service and this Sigo CLI could not negotiate Agent access.",
        error instanceof EnvironmentUpdateRequired && error.action === "update_client"
          ? "sigo update"
          : "Update Sigo and restart the local Computer service.",
      );
    if (cancel?.aborted) throw new CliFailure("failed", "Agent wait canceled.", "sigo agent view");
  }
  if (!final) {
    if (operation.action === "reply" || operation.action === "stop")
      throw agentFailure({ kind: "agent_error", code: "outcome_unknown" });
    throw new CliFailure(
      "failed",
      "The Agent stream ended before the result arrived.",
      "sigo status",
    );
  }
  if (final.kind === "error" || final.kind === "pending" || final.kind === "approval_required")
    rejectRemoteComputer(final, computerId);
  if (final.kind === "agent_error") throw agentFailure(final);
  return final;
}

interface SelectedAgent {
  entry: CliAgentEntry;
  row: AgentRow;
}

function agentCatalog(
  catalog: ReferenceComputer[],
  entries: ReadonlyMap<string, CliAgentEntry>,
): ReferenceComputer[] {
  return catalog.map((computer) => ({
    ...computer,
    targets: computer.targets.map((target) => ({
      ...target,
      spaces: target.spaces.map((space) => ({
        ...space,
        tabs: space.tabs.map((tab) => ({
          ...tab,
          panes: tab.panes.flatMap((pane) => {
            const entry =
              pane.terminalAddress &&
              entries.get(keyOf(computer.id, target.id, pane.terminalAddress));
            return entry ? [{ ...pane, name: entry.title }] : [];
          }),
        })),
      })),
    })),
  }));
}

async function loadAgents(
  context: CliContext,
  flags: ComputerFlags,
  command: string,
  selector?: string,
) {
  const catalog = await readWorkbenchCatalog(context, {
    command,
    kind: "pane",
    computer: flags.computer,
    selector,
  });
  const entries = new Map<string, CliAgentEntry>();
  const completedComputers = new Set<string>();
  const successes = await Promise.all(
    catalog.computers.map(async (computer) => {
      if (!computer.snapshot) return false;
      const found: CliAgentEntry[] = [];
      try {
        const result = await requestAgent(
          context,
          catalog,
          computer.id,
          { action: "list" },
          ({ entry }) => {
            found.push(entry);
          },
        );
        if (result.kind !== "listed") throw new Error("Unexpected Agent list result.");
        for (const entry of found) entries.set(entryKey(entry), entry);
        completedComputers.add(computer.id);
        return true;
      } catch (error: unknown) {
        const failure =
          error instanceof CliFailure
            ? error
            : new CliFailure("failed", "Could not list agents on this Computer.", "sigo status");
        if (catalog.computers.length === 1) throw failure;
        catalog.issues.push({
          computerId: computer.id,
          computerName: computer.name,
          targetId: null,
          error: failure.error,
        });
        return false;
      }
    }),
  );
  if (!successes.includes(true)) {
    const issue = catalog.issues[0]?.error;
    if (issue) throw new CliFailure(issue.code, issue.message, issue.next);
  }
  const selected = new Map<string, SelectedAgent>();
  for (const terminal of catalog.terminalRows) {
    if (terminal.state !== "live") continue;
    const { computerId, targetId, computer, target, address, selector: reference } = terminal;
    const key = keyOf(computerId, targetId, address);
    const entry = entries.get(key);
    if (!entry) continue;
    selected.set(key, {
      entry,
      row: {
        selector: reference,
        computerId,
        computer,
        targetId,
        target,
        address,
        name: entry.title,
        state: stateOf(entry),
        agent: entry.agent,
        message: entry.message,
        progress: entry.progress,
        request: entry.request,
      },
    });
  }
  catalog.catalog = agentCatalog(catalog.catalog, entries);
  const scope = catalog.account?.completionScope;
  if (scope) {
    for (const computer of catalog.computers) {
      const generation = computer.entry?.generation;
      if (computer.local || !generation || !completedComputers.has(computer.id)) continue;
      const names: CachedRemoteAgent[] = [];
      for (const { row } of selected.values()) {
        if (row.computerId === computer.id) names.push({ name: row.name, selector: row.selector });
      }
      try {
        saveRemoteAgentNames(context.stateDirectory, scope, computer.id, generation, names);
      } catch {
        // The authenticated command still succeeds if its offline snapshot cannot be written.
      }
    }
  }
  return { catalog, selected };
}

async function chooseAgent(
  context: CliContext,
  flags: ComputerFlags,
  command: string,
  selector?: string,
) {
  const { catalog, selected } = await loadAgents(context, flags, command, selector);
  const { computerId, targetId, terminalAddress } = await requireWorkbenchReference(
    catalog,
    "pane",
    selector,
    command,
  );
  const agent =
    targetId && terminalAddress && selected.get(keyOf(computerId, targetId, terminalAddress));
  if (!agent)
    throw new CliFailure("failed", "The selected agent is unavailable.", "sigo agent list");
  return { catalog, ...agent };
}

async function list(context: CliContext, flags: ComputerFlags, inbox: boolean) {
  const { catalog, selected } = await loadAgents(
    context,
    flags,
    inbox ? "sigo inbox" : "sigo agent list",
  );
  const agents = [...selected.values()]
    .filter(({ entry }) => !inbox || entry.group === "attention")
    .map(({ row }) => row);
  if (!context.output.json) {
    for (const { computerName, error } of catalog.issues)
      context.output.progress(
        `${computerName ? `${display(computerName)}: ` : ""}${error.message}\nNext: ${error.next}`,
      );
  }
  await context.output.result(
    { type: inbox ? "inbox" : "agent_list", agents, issues: catalog.issues },
    agents.length
      ? table(
          agents.map(({ selector, computer, name, state }) => [
            display(computer),
            display(name),
            state,
            selector,
          ]),
        ).join("\n")
      : inbox
        ? "No agents need you."
        : "No agents found.",
    true,
  );
}

export async function listAgents(context: CliContext, flags: ComputerFlags): Promise<void> {
  await list(context, flags, false);
}

export async function inbox(context: CliContext, flags: ComputerFlags): Promise<void> {
  await list(context, flags, true);
}

export async function viewAgent(
  context: CliContext,
  flags: ComputerFlags & WebFlags,
  selector?: string,
): Promise<void> {
  const { row, catalog, entry } = await chooseAgent(context, flags, "sigo agent view", selector);
  if (flags.web)
    return openResourceWeb(context, {
      path: terminalBrowserPath(entry.reference),
      service: catalog.account?.service,
      localOwner: catalog.computers.some(
        (computer) => computer.id === row.computerId && computer.local,
      ),
    });
  await context.output.result(
    { type: "agent_view", agent: row },
    [
      `${display(row.name)} · ${row.state}`,
      `  Computer: ${display(row.computer)}`,
      `  Reference: ${row.selector}`,
      ...(row.message ? [`  Message: ${display(row.message)}`] : []),
    ].join("\n"),
  );
}

export async function replyAgent(
  context: CliContext,
  flags: AgentReplyFlags,
  selector?: string,
  text?: string,
): Promise<void> {
  const command = "sigo agent reply";
  const supplied = [text, flags.text, flags.key].filter((item) => item !== undefined);
  const parsed = agentReplyInputSchema.safeParse(
    flags.key !== undefined
      ? { kind: "key", key: flags.key }
      : { kind: "text", text: flags.text ?? text },
  );
  if (supplied.length !== 1 || !parsed.success)
    throw new CliFailure(
      "usage",
      "Provide one line of reply text or one supported key.",
      `${command} --help`,
    );
  const { catalog, row, entry } = await chooseAgent(context, flags, command, selector);
  if (!entry.request)
    throw new CliFailure(
      "failed",
      "The selected agent has no current Request to answer.",
      "sigo inbox",
    );
  const result = await requestAgent(context, catalog, row.computerId, {
    action: "reply",
    request: entry.request,
    input: parsed.data,
  });
  if (result.kind !== "reply") throw new Error("Unexpected Agent reply result.");
  if (result.result.status !== "sent")
    throw new CliFailure("failed", "The Request is no longer available to answer.", "sigo inbox");
  await context.output.result(
    { type: "agent_reply", selector: row.selector },
    `Replied to ${display(row.name)}.`,
  );
}

export async function stopAgent(
  context: CliContext,
  flags: ComputerFlags & { yes: boolean },
  selector?: string,
): Promise<void> {
  const command = "sigo agent stop";
  const { catalog, row, entry } = await chooseAgent(context, flags, command, selector);
  await confirmChange(flags.yes, `Stop the turn for ${display(row.name)}?`, command);
  const { reference, createdAt, turn, state, since } = entry;
  const result = await requestAgent(context, catalog, row.computerId, {
    action: "stop",
    agent: { reference, createdAt, turn, state, since },
  });
  if (result.kind !== "stopped") throw new Error("Unexpected Agent stop result.");
  await context.output.result(
    { type: "agent_stop", selector: row.selector },
    `Stopped ${display(row.name)}.`,
  );
}

export async function waitAgent(
  context: CliContext,
  flags: AgentWaitFlags,
  selector?: string,
): Promise<void> {
  const command = "sigo agent wait";
  const seconds = Number(flags.timeout);
  if (!/^\d+$/u.test(flags.timeout) || seconds < 1 || seconds * 1000 > MAX_AGENT_WAIT_MS)
    throw new CliFailure("usage", "Enter a timeout from 1 to 3600 seconds.", `${command} --help`);
  const { catalog, row, entry } = await chooseAgent(context, flags, command, selector);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  try {
    const { reference, createdAt } = entry;
    const result = await requestAgent(
      context,
      catalog,
      row.computerId,
      { action: "wait", agent: { reference, createdAt }, timeoutMs: seconds * 1000 },
      ({ entry: current }) => {
        const state = stateOf(current);
        if (context.output.json)
          context.output.record({
            schemaVersion: 1,
            type: "agent_state",
            selector: row.selector,
            state,
          });
        else context.output.progress(`${display(current.title)} · ${state}`);
      },
      controller.signal,
    );
    if (result.kind !== "done") throw new Error("Unexpected Agent wait result.");
    await context.output.result(
      { type: "agent_wait", selector: row.selector, state: "Done", until: flags.until },
      `${display(result.entry.title)} · Done`,
    );
  } finally {
    process.off("SIGINT", stop);
  }
}
