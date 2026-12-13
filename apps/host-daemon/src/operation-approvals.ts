import { randomUUID } from "node:crypto";

import type { InboxSource } from "@sigo/notifications/server";
import type {
  OperationApproval,
  OperationApprovalDecision,
  OperationApprovalState,
} from "@sigo/terminals/contract";

import type { AgentContext } from "./agent-context.ts";
import type { NativeCaller } from "./native-caller.ts";

export interface OperationApprovalFacts {
  action: string;
  target: string;
}

export type OperationAdmissionError =
  | { kind: "approval_required"; requestId: string }
  | { kind: "error"; code: "caller_identity_unavailable" | "approval_unavailable" };

type Execute = (signal: AbortSignal) => Promise<boolean>;

interface Request {
  view: OperationApproval;
  execute?: Execute | undefined;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_REQUESTS = 64;
const REQUEST_LIFETIME_MS = 120_000;
const SETTLED_LIFETIME_MS = 30_000;
const MAX_EXECUTION_MS = 30_000;

function display(value: string, fallback: string): string {
  // Hide control sequences and direction overrides without changing ordinary localized names.
  return (
    value
      .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
      .trim()
      .slice(0, 160) || fallback
  );
}

export class OperationApprovals {
  readonly #records = new Map<string, Request>();
  readonly #listeners = new Set<() => void>();

  readonly #origin: () => string;
  readonly #classify: (caller: NativeCaller, signal: AbortSignal) => Promise<AgentContext>;
  readonly #lifetime: AbortSignal;
  readonly #scope: (() => string) | undefined;

  constructor(
    origin: () => string,
    classify: (caller: NativeCaller, signal: AbortSignal) => Promise<AgentContext>,
    lifetime: AbortSignal,
    scope?: () => string,
  ) {
    this.#origin = origin;
    this.#classify = classify;
    this.#lifetime = lifetime;
    this.#scope = scope;
    lifetime.addEventListener(
      "abort",
      () => {
        for (const { timer } of this.#records.values()) clearTimeout(timer);
        this.#records.clear();
        this.#changed();
      },
      { once: true },
    );
  }

  #changed() {
    for (const callback of this.#listeners) callback();
  }

  #settle(request: Request, state: OperationApprovalState, decidedBy?: string) {
    clearTimeout(request.timer);
    request.execute = undefined;
    request.view = { ...request.view, state, ...(decidedBy && { decidedBy }) };
    request.timer = setTimeout(() => {
      this.#records.delete(request.view.id);
      this.#changed();
    }, SETTLED_LIFETIME_MS).unref();
    this.#changed();
  }

  snapshot(): OperationApproval[] {
    return Array.from(this.#records.values(), ({ view }) => view).toReversed();
  }

  attach(inbox: InboxSource): InboxSource {
    return {
      current: () => {
        const current = inbox.current();
        const approvals = this.snapshot();
        if (!approvals.length) return current;
        return {
          ...current,
          inbox: { ...(current?.inbox ?? { entries: [], fallback: null }), approvals },
          resolve: (target) => current?.resolve(target) ?? { status: "core_unavailable" },
        };
      },
      subscribe: (callback) => {
        const unsubscribe = inbox.subscribe(callback);
        this.#listeners.add(callback);
        return () => {
          this.#listeners.delete(callback);
          unsubscribe();
        };
      },
    };
  }

  async run<T>(
    caller: NativeCaller,
    facts: OperationApprovalFacts,
    execute: (signal: AbortSignal) => Promise<T>,
    requestSignal?: AbortSignal,
    succeeded: (result: T) => boolean = () => true,
  ): Promise<T | OperationAdmissionError> {
    const scope = this.#scope?.();
    const signal = requestSignal
      ? AbortSignal.any([requestSignal, this.#lifetime])
      : this.#lifetime;
    const context = await this.#classify(
      caller,
      AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
    );
    signal.throwIfAborted();
    if (context.kind === "unknown") return { kind: "error", code: "caller_identity_unavailable" };
    if (context.kind === "ordinary") return execute(signal);
    if (this.#records.size >= MAX_REQUESTS) return { kind: "error", code: "approval_unavailable" };
    const id = randomUUID();
    const createdAt = Date.now();
    const view: OperationApproval = {
      id,
      origin: display(this.#origin(), "This computer"),
      agent: display(context.pane.agent ?? "", "Coding agent"),
      terminal: { ...context.pane.terminal },
      action: display(facts.action, "Operation"),
      target: display(facts.target, "Target unavailable"),
      createdAt,
      expiresAt: createdAt + REQUEST_LIFETIME_MS,
      state: "pending",
    };
    const request: Request = {
      view,
      execute: async (approvalSignal) =>
        scope === this.#scope?.() && succeeded(await execute(approvalSignal)),
      timer: setTimeout(() => this.#settle(request, "expired"), REQUEST_LIFETIME_MS).unref(),
    };
    this.#records.set(id, request);
    this.#changed();
    return { kind: "approval_required", requestId: id };
  }

  async decide(
    id: string,
    decision: OperationApprovalDecision,
    authority: { active(): boolean; label: string; signal?: AbortSignal | undefined },
  ): Promise<OperationApproval | undefined> {
    if (!authority.active() || authority.signal?.aborted || this.#lifetime.aborted) return;
    const request = this.#records.get(id);
    if (!request || request.view.state !== "pending") return request?.view;
    if (request.view.expiresAt <= Date.now()) {
      this.#settle(request, "expired");
      return request.view;
    }
    const actor = display(authority.label, "Trusted device");
    if (decision === "decline") {
      this.#settle(request, "declined", actor);
      return request.view;
    }
    const execute = request.execute;
    if (!execute) return request.view;
    // Claim synchronously before the first await and discard the executable record immediately.
    clearTimeout(request.timer);
    request.execute = undefined;
    request.view = { ...request.view, state: "executing", decidedBy: actor };
    this.#changed();
    const budget = AbortSignal.timeout(MAX_EXECUTION_MS);
    const signal = AbortSignal.any([
      this.#lifetime,
      budget,
      ...(authority.signal ? [authority.signal] : []),
    ]);
    try {
      if (!authority.active() || signal.aborted) this.#settle(request, "unavailable", actor);
      else this.#settle(request, (await execute(signal)) ? "approved" : "unavailable", actor);
    } catch {
      this.#settle(request, "outcome_unknown", actor);
    }
    return request.view;
  }
}
