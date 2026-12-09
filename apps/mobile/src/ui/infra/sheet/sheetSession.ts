// Request lifecycle for a feature-owned sheet -- React-free, with the native sheet injected via SheetDriver.
//
// One SheetController corresponds to one feature-declared <Sheet>; each present() is a request that settles exactly once:
//   - confirmed: feature calls confirm(value); cancelled: cancel button / backdrop / swipe-down / back button / yield / unmount;
//   - failed: native presentation throws; declined: this sheet already has an accepted request running, so the new request is explicitly declined.
// Settlement timing = native dismissal finished (didDismiss or dismiss() settled): when the caller presents the next sheet on outcome, the current one has already left.
// Calling present() again while dismissing queues the request and presents after native dismissal completes.
import { createStore } from "@sigo/state";

import type { PresentationSlot, SheetPresenceScope } from "../sheet-presence/sheetPresence.ts";

export type SheetOutcome<T> =
  | { readonly status: "confirmed"; readonly value: T }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly error: unknown }
  | { readonly status: "declined" };

export interface SheetController<T> {
  /** Present and return the outcome of this request; never rejects. */
  readonly present: () => Promise<SheetOutcome<T>>;
  /** Confirm this request with value and dismiss (outcome settles after dismissal completes). No-op if no active request. */
  readonly confirm: (value: T) => void;
  /** Cancel this request and dismiss. No-op if no active request. */
  readonly cancel: () => void;
}

/** Minimal driver surface for a native sheet (production = TrueSheet instance). */
export interface SheetDriver {
  readonly present: () => Promise<void>;
  readonly dismiss: () => Promise<void>;
}

type Phase = "idle" | "waiting" | "presenting" | "presented" | "dismissing";
type Decision<T> =
  | { readonly status: "confirmed"; readonly value: T }
  | { readonly status: "cancelled" };

interface Request<T> {
  readonly resolve: (outcome: SheetOutcome<T>) => void;
  readonly prepare: (() => void) | undefined;
  settled: boolean;
}

interface Binding {
  readonly id: string;
  readonly parentId: string | null;
  readonly driver: SheetDriver;
  readonly host: object;
  readonly presence: SheetPresenceScope;
}

const CANCELLED = { status: "cancelled" } as const;

const sessions = new WeakMap<object, SheetSession<never>>();

/** Controller -> session (internal to `<Sheet>`, not exported from ui entrypoint). */
export function sessionOf<T>(controller: SheetController<T>): SheetSession<T> {
  const session = sessions.get(controller);
  if (session === undefined) throw new Error("Sheet controller must come from useSheet()");
  return session as unknown as SheetSession<T>;
}

export class SheetSession<T> {
  readonly store = createStore<{ phase: Phase; covering: boolean; presentations: number }>(() => ({
    phase: "idle",
    covering: false,
    presentations: 0,
  }));

  private get phase() {
    return this.store.getState().phase;
  }
  private binding: Binding | null = null;
  private active: Request<T> | null = null;
  private queued: Request<T> | null = null;
  private decision: Decision<T> | null = null;
  private slot: PresentationSlot | null = null;
  private dismissEventSeen = false;
  /** Count of requests already settled by dismiss() whose didDismiss event has not yet arrived (swallowed on arrival). */
  private staleDismissEvents = 0;
  readonly controller: SheetController<T> = {
    present: () => this.request(undefined),
    confirm: (value) => this.decide({ status: "confirmed", value }),
    cancel: () => this.decide(CANCELLED),
  };

  constructor() {
    sessions.set(this.controller, this as unknown as SheetSession<never>);
  }

  /** Bind the native driver and stack parent when `<Sheet>` mounts; returns unbind (unmount settles pending requests as cancelled). */
  attach(binding: Binding): () => void {
    if (this.binding !== null) this.teardown();
    this.staleDismissEvents = 0;
    this.binding = binding;
    return () => {
      if (this.binding !== binding) return;
      this.teardown();
      this.binding = null;
    };
  }

  /** Request with setup callback; `prepare` is called once when this request is accepted and about to present. */
  request(prepare: (() => void) | undefined): Promise<SheetOutcome<T>> {
    return new Promise((resolve) => {
      const request: Request<T> = { resolve, prepare, settled: false };
      if (this.binding === null) {
        this.settle(request, { status: "failed", error: new Error("Sheet is not mounted") });
        return;
      }
      if (this.active === null) {
        this.active = request;
        void this.start();
        return;
      }
      const leaving = this.phase === "dismissing" || this.decision !== null;
      if (leaving && this.queued === null) {
        this.queued = request;
        return;
      }
      this.settle(request, { status: "declined" });
    });
  }

  private async start(): Promise<void> {
    const binding = this.binding;
    const request = this.active;
    if (binding === null || request === null) return;
    this.decision = null;
    request.prepare?.();
    this.setPhase("waiting");
    const slot = binding.presence.acquire(binding.id, binding.parentId, this.release);
    this.slot = slot;
    await slot.ready;
    if (this.slot !== slot) return;
    this.slot = null;
    this.setPhase("presenting");
    slot.abort();
    if (this.binding !== binding || this.active !== request) return;
    try {
      await binding.driver.present();
    } catch (error) {
      if (this.active === request) this.finish({ status: "failed", error });
      return;
    }
    if (this.active === request && this.phase === "presenting") this.nativeDidPresent(binding.host);
  }

  private decide(decision: Decision<T>): void {
    if (this.active === null || this.decision !== null) return;
    this.decision = decision;
    switch (this.phase) {
      case "waiting":
        this.slot?.abort();
        this.slot = null;
        this.finish(decision);
        return;
      case "presented":
        this.beginDismiss();
        return;
      default:
        return;
    }
  }

  private beginDismiss(): void {
    const binding = this.binding;
    const request = this.active;
    if (binding === null || request === null) return;
    this.setPhase("dismissing");
    this.dismissEventSeen = false;
    const done = () => {
      if (this.active !== request) return;
      if (!this.dismissEventSeen) this.staleDismissEvents += 1;
      this.finish(this.decision ?? CANCELLED);
    };
    binding.driver.dismiss().then(done, done);
  }

  /** Yield: an unrelated sheet is presenting or the stack is dismissing; close this sheet as cancelled. */
  private release = () => {
    const queued = this.queued;
    this.queued = null;
    if (queued !== null) this.settle(queued, CANCELLED);
    this.decide(CANCELLED);
  };

  nativeDidPresent(host: object): void {
    if (this.binding?.host !== host) return;
    if (this.phase !== "presenting") return;
    this.setPhase("presented");
    if (this.decision !== null) this.beginDismiss();
  }

  nativeWillDismiss(host: object): void {
    if (this.binding?.host !== host) return;
    if (this.phase === "presented" || this.phase === "presenting") {
      this.dismissEventSeen = false;
      this.setPhase("dismissing");
    }
  }

  nativeDidDismiss(host: object): void {
    if (this.binding?.host !== host) return;
    if (this.staleDismissEvents > 0) {
      this.staleDismissEvents -= 1;
      return;
    }
    this.dismissEventSeen = true;
    if (this.active === null) return;
    if (this.phase !== "presented" && this.phase !== "dismissing") return;
    this.finish(this.decision ?? CANCELLED);
  }

  nativePosition(host: object, covering: boolean): void {
    if (
      this.binding?.host !== host ||
      this.phase === "idle" ||
      covering === this.store.getState().covering
    )
      return;
    this.store.setState({ covering });
    this.publish();
  }

  private finish(outcome: SheetOutcome<T>): void {
    const request = this.active;
    this.active = null;
    this.decision = null;
    this.setPhase("idle");
    if (request !== null) this.settle(request, outcome);
    const next = this.queued;
    this.queued = null;
    if (next !== null && this.binding !== null) {
      this.active = next;
      void this.start();
    } else if (next !== null) {
      this.settle(next, CANCELLED);
    }
  }

  private teardown(): void {
    this.slot?.abort();
    this.slot = null;
    const decision = this.decision ?? CANCELLED;
    const request = this.active;
    const queued = this.queued;
    this.active = null;
    this.queued = null;
    this.decision = null;
    this.setPhase("idle");
    if (request !== null) this.settle(request, decision);
    if (queued !== null) this.settle(queued, CANCELLED);
  }

  private settle(request: Request<T>, outcome: SheetOutcome<T>): void {
    if (request.settled) return;
    request.settled = true;
    request.resolve(outcome);
  }

  private setPhase(phase: Phase): void {
    if (this.phase === phase) return;
    this.store.setState((state) => ({
      phase,
      covering: phase === "idle" ? false : state.covering,
      presentations: state.presentations + Number(phase === "presenting"),
    }));
    this.publish();
  }

  private publish(): void {
    const binding = this.binding;
    if (binding === null) return;
    const active =
      this.phase === "presenting" || this.phase === "presented" || this.phase === "dismissing";
    binding.presence.report(binding.id, {
      active,
      covering: active && this.store.getState().covering,
      parentId: binding.parentId,
      release: this.release,
    });
  }
}
