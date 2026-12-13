import type { InboxSource } from "@sigo/notifications/server";
import {
  sameTerminalReference,
  type ControlHolder,
  type InboxEntry,
  type InboxRequest,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { readInbox, replyToRequest, type QuickReplyContext } from "@sigo/terminals/server";

import type { AgentOperation, AgentRecord } from "./cli-agent-contract.ts";

interface AgentOptions extends QuickReplyContext {
  inbox: InboxSource;
  watchCore: (controller: AbortController) => () => void;
}

export interface AgentCaller {
  holder: ControlHolder;
  active(): boolean;
  watch?(controller: AbortController): () => void;
  replied?(request: InboxRequest): void;
}

export type ServeAgent = (
  operation: AgentOperation,
  caller: AgentCaller,
  signal: AbortSignal,
) => AsyncIterable<AgentRecord>;

function findAgent(inbox: InboxSource, reference: TerminalReference): InboxEntry | undefined {
  return inbox
    .current()
    ?.inbox.entries.find((entry) => sameTerminalReference(entry.reference, reference));
}

const MAX_WAIT_BACKLOG = 64;
const WRITE_TIMEOUT_MS = 6_000;

async function* watchAgent(
  inbox: InboxSource,
  { agent, timeoutMs }: Extract<AgentOperation, { action: "wait" }>,
  signal: AbortSignal,
): AsyncGenerator<AgentRecord> {
  const events: AgentRecord[] = [];
  let ended = false;
  let overflow = false;
  let previous: InboxEntry | undefined;
  let wake: (() => void) | undefined;
  const publish = (record: AgentRecord) => {
    if (ended) return;
    if (events.length >= MAX_WAIT_BACKLOG) overflow = true;
    else events.push(record);
    ended = overflow || record.kind !== "agent";
    wake?.();
  };
  const observe = () => {
    const projected = inbox.current();
    if (!projected || projected.resolve(agent.reference).status === "core_unavailable") {
      publish({ kind: "agent_error", code: "core_unavailable" });
      return;
    }
    const entry = projected.inbox.entries.find((each) =>
      sameTerminalReference(each.reference, agent.reference),
    );
    if (!entry || entry.createdAt !== agent.createdAt) {
      publish({ kind: "agent_error", code: "agent_gone" });
      return;
    }
    if (entry.state === "done") {
      publish({ kind: "done", entry });
      return;
    }
    if (
      !previous ||
      previous.state !== entry.state ||
      previous.turn !== entry.turn ||
      previous.since !== entry.since
    ) {
      previous = entry;
      publish({ kind: "agent", entry });
    }
  };
  const unwatch = inbox.subscribe(observe);
  const timer = setTimeout(() => publish({ kind: "agent_error", code: "wait_timeout" }), timeoutMs);
  const abort = () => wake?.();
  signal.addEventListener("abort", abort, { once: true });
  try {
    observe();
    while (true) {
      signal.throwIfAborted();
      if (overflow) throw new Error("Agent stream backlog exceeded its limit.");
      const next = events.shift();
      if (next) yield next;
      else if (ended) return;
      else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    }
  } finally {
    clearTimeout(timer);
    unwatch();
    signal.removeEventListener("abort", abort);
  }
}

export function createCliAgent(options: AgentOptions): ServeAgent {
  const { inbox, control, coreSessions, environmentId, watchCore } = options;
  const replies = new Set<string>();

  async function write(
    operation: Extract<AgentOperation, { action: "reply" | "stop" }>,
    caller: AgentCaller,
    signal: AbortSignal,
  ): Promise<AgentRecord> {
    if (operation.action === "reply") {
      const { request, input } = operation;
      const ref = request.reference;
      if (ref.environmentId !== environmentId) return { kind: "agent_error", code: "agent_gone" };
      const key = JSON.stringify([
        ref.coreId,
        ref.address,
        request.createdAt,
        request.turn,
        request.blockedAt,
      ]);
      const handler = control.handlerSince(ref, request.blockedAt);
      if (replies.has(key) || handler?.input)
        return {
          kind: "reply",
          result: { status: "handled", handler, agent: findAgent(inbox, ref) ?? null },
        };
      replies.add(key);
      try {
        caller.replied?.(request);
        const result = await replyToRequest(options, request, input, caller.holder, signal);
        return typeof result === "string"
          ? { kind: "agent_error", code: result }
          : { kind: "reply", result };
      } finally {
        replies.delete(key);
      }
    }

    const { agent } = operation;
    if (agent.reference.environmentId !== environmentId)
      return { kind: "agent_error", code: "agent_gone" };
    const projected = await readInbox(coreSessions, environmentId, signal).catch(() => undefined);
    if (!projected || projected.resolve(agent.reference).status === "core_unavailable")
      return { kind: "agent_error", code: "core_unavailable" };
    const entry = projected.inbox.entries.find((item) =>
      sameTerminalReference(item.reference, agent.reference),
    );
    if (!entry || entry.createdAt !== agent.createdAt)
      return { kind: "agent_error", code: "agent_gone" };
    if (
      entry.state !== agent.state ||
      entry.turn !== agent.turn ||
      entry.since !== agent.since ||
      (entry.state !== "working" && entry.state !== "blocked")
    )
      return { kind: "agent_error", code: "agent_changed" };
    if (!caller.active()) return { kind: "error", code: "device_revoked" };
    const outcome = await control.interrupt(agent.reference, caller.holder, signal);
    if (outcome === "stopped") return { kind: "stopped" };
    return {
      kind: "agent_error",
      code:
        outcome === "unknown"
          ? "outcome_unknown"
          : outcome === "unavailable"
            ? "core_unavailable"
            : outcome,
    };
  }

  return async function* serve(operation, caller, signal) {
    if (!caller.active()) {
      yield { kind: "error", code: "device_revoked" };
      return;
    }
    const core = new AbortController();
    const callerWatch = new AbortController();
    const unwatchCore = watchCore(core);
    const unwatchCaller = caller.watch?.(callerWatch);
    const lifetime = AbortSignal.any([core.signal, callerWatch.signal, signal]);
    try {
      if (operation.action === "list") {
        const projected = inbox.current();
        if (!projected) {
          yield { kind: "agent_error", code: "core_unavailable" };
          return;
        }
        for (const entry of projected.inbox.entries) {
          lifetime.throwIfAborted();
          if (entry.state !== null) yield { kind: "agent", entry };
        }
        yield { kind: "listed" };
      } else if (operation.action === "wait") {
        if (operation.agent.reference.environmentId !== environmentId)
          yield { kind: "agent_error", code: "agent_gone" };
        else yield* watchAgent(inbox, operation, lifetime);
      } else {
        const limit = AbortSignal.any([lifetime, AbortSignal.timeout(WRITE_TIMEOUT_MS)]);
        let result: AgentRecord;
        try {
          limit.throwIfAborted();
          result = await write(operation, caller, limit);
        } catch {
          result = { kind: "agent_error", code: "outcome_unknown" };
        }
        if (!caller.active()) result = { kind: "agent_error", code: "outcome_unknown" };
        yield result;
      }
    } catch (error: unknown) {
      if (signal.aborted) return;
      if (callerWatch.signal.aborted) yield { kind: "error", code: "device_revoked" };
      else if (core.signal.aborted) yield { kind: "agent_error", code: "core_unavailable" };
      else throw error;
    } finally {
      unwatchCore();
      unwatchCaller?.();
    }
  };
}
