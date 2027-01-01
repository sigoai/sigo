import { effect, signal, untracked } from "nsh";

/** Commands whose state lives in a mounted component instead of a native controller. */
export type ComponentCommandId =
  | "next-attention"
  | "toggle-sidebar"
  | "toggle-files"
  | "show-all-panes"
  | "toggle-right-panel"
  | "rename-pane"
  | "rename-tab";

/** Runs the command, or returns `false` when this component is not its current target. */
export type ComponentCommandHandler = () => boolean;

const handlers = new Map<ComponentCommandId, Set<ComponentCommandHandler>>();

/** Offers `handler` for `action` while its component is mounted; returns the disposer. */
export function registerComponentCommand(
  action: ComponentCommandId,
  handler: ComponentCommandHandler,
): () => void {
  const registered = handlers.get(action) ?? new Set<ComponentCommandHandler>();
  handlers.set(action, registered);
  registered.add(handler);
  return () => {
    registered.delete(handler);
  };
}

/** Runs `action` in the first mounted component that owns its target. */
export function runComponentCommand(action: ComponentCommandId): boolean {
  for (const handler of handlers.get(action) ?? []) {
    if (handler()) return true;
  }
  return false;
}

/** Commands about one named thing, which its component may only show a moment later. */
export type TargetedCommandId = "rename-pane" | "rename-space" | "show-computer";

const targeted = signal<{ readonly id: TargetedCommandId; readonly targetId: string } | null>(null);

/** Asks the component that shows `targetId` to run `id`. A newer request replaces this one. */
export function requestTargetedCommand(id: TargetedCommandId, targetId: string): void {
  targeted.set({ id, targetId });
}

/**
 * Runs requests for `id` while the calling component is mounted. `run` returns `false` when its
 * target is not ready, and runs again when a signal it read changes.
 */
export function handleTargetedCommand(
  id: TargetedCommandId,
  run: (targetId: string) => boolean,
): void {
  effect(() => {
    const request = targeted();
    if (request?.id === id && run(request.targetId)) untracked(() => targeted.set(null));
  });
}
