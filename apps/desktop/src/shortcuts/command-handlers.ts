/** Commands whose state lives in a mounted component instead of a native controller. */
export type ComponentCommandId =
  | "next-attention"
  | "toggle-files"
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
