type DisconnectListener = (environmentId: string) => void;

const listeners = new Set<DisconnectListener>();

/**
 * Registers a cleanup hook invoked when this device disconnects from an Environment.
 * Allows optional shell layers (such as pre-cutover closed-tab undo history) to subscribe
 * without `features/environment` importing from `features/workbench`.
 */
export function registerEnvironmentDisconnectListener(listener: DisconnectListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyEnvironmentDisconnected(environmentId: string): void {
  for (const listener of listeners) {
    listener(environmentId);
  }
}
