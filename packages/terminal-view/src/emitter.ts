// Minimal event emitter for view events: grouped by event name, subscribe returns an unsubscribe callback.

export type Listener<T> = (payload: T) => void;

type ListenerSets<Events> = { [K in keyof Events]?: Set<Listener<Events[K]>> };

export class Emitter<Events extends object> {
  // Mapped by event name to typed listener sets so reads and writes need no type assertions.
  #listeners: ListenerSets<Events> = {};

  on<K extends keyof Events>(type: K, listener: Listener<Events[K]>): () => void {
    const set: Set<Listener<Events[K]>> = (this.#listeners[type] ??= new Set());
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    const set = this.#listeners[type];
    if (!set) return;
    // Snapshot first: listeners may unsubscribe inside their callback.
    for (const listener of Array.from(set)) listener(payload);
  }

  clear(): void {
    this.#listeners = {};
  }
}
