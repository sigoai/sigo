// Worker-to-engine message fan-out for the local terminal engine (engine.ts).
import type { EngineEvent, Slot } from "./engine-types.ts";
import type { FromWorker } from "./protocol.ts";

export interface WorkerMessageHooks {
  /** Slot currently owning `id`, so stale workers' messages can be dropped. */
  slotOf(id: string): Slot | undefined;
  /** Record a fresh screen SAB for `id` and notify the caller. */
  onScreen(id: string, buffer: SharedArrayBuffer): void;
  emit(event: EngineEvent): void;
  rebuild(slot: Slot, reason: "memory" | "crash"): void;
}

/** Route one parsed worker message to engine events, request settlement, or worker rebuild. */
export function receiveFromWorker(
  slot: Slot,
  message: FromWorker,
  hooks: WorkerMessageHooks,
): void {
  switch (message.t) {
    case "ready":
      return;
    case "screen": {
      if (hooks.slotOf(message.id) !== slot) return;
      hooks.onScreen(message.id, message.buffer);
      return;
    }
    case "image": {
      if (hooks.slotOf(message.id) !== slot) return;
      const { t: _t, ...pixels } = message;
      hooks.emit({ kind: "image", ...pixels });
      return;
    }
    case "tracedFrame":
      if (hooks.slotOf(message.id) === slot)
        hooks.emit({
          kind: "tracedFrame",
          id: message.id,
          frame: message.frame,
          traces: message.traces,
        });
      return;
    case "answer":
      if (hooks.slotOf(message.id) !== slot) return;
      hooks.emit({ kind: "answer", id: message.id, data: message.data });
      return;
    case "title":
    case "bell":
    case "clipboard": {
      if (hooks.slotOf(message.id) !== slot) return;
      if (message.t === "title")
        hooks.emit({ kind: "title", id: message.id, title: message.title });
      else if (message.t === "bell") hooks.emit({ kind: "bell", id: message.id });
      else
        hooks.emit({
          kind: "clipboard",
          id: message.id,
          target: message.target,
          text: message.text,
        });
      return;
    }
    case "reply": {
      const pending = slot.pending.get(message.req);
      slot.pending.delete(message.req);
      pending?.resolve(message.value);
      return;
    }
    case "failed": {
      const pending = slot.pending.get(message.req);
      slot.pending.delete(message.req);
      pending?.reject(new Error(message.reason));
      return;
    }
    case "overflow":
      return hooks.rebuild(slot, "memory");
    case "crash":
      return hooks.rebuild(slot, "crash");
  }
}
