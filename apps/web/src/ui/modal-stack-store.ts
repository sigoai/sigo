import { createStore } from "@sigo/state";

type ModalStackListener = () => void;
type SchedulePublication = (publish: () => void) => void;

const EMPTY_MODAL_STACK: readonly string[] = [];

interface ModalStackStore {
  getServerSnapshot: () => readonly string[];
  getSnapshot: () => readonly string[];
  readonly view: ReturnType<typeof createStore<readonly string[]>>;
  register: (id: string) => () => void;
  subscribe: (listener: ModalStackListener) => () => void;
}

function publishAfterAnimationFrame(publish: () => void) {
  if (typeof window === "undefined") {
    publish();
    return;
  }

  const requestFrame =
    window.requestAnimationFrame ?? ((callback: () => void) => window.setTimeout(callback, 16));
  requestFrame(publish);
}

function hasSameEntries(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

/**
 * Modal stack: registers modals in open order within the same portal mount point, with the last registered entry on top.
 *
 * Separates the mutable stack from the published snapshot: between unregistering and the next publication,
 * subscribers still read the previous stack to avoid z-index jumps during close animations.
 */
export function createModalStackStore(
  schedulePublication: SchedulePublication = publishAfterAnimationFrame,
): ModalStackStore {
  const stack: string[] = [];
  const view = createStore(() => EMPTY_MODAL_STACK);

  const publish = () => {
    if (!hasSameEntries(view.getState(), stack)) view.setState([...stack], true);
  };

  const getSnapshot = view.getState;

  return {
    view,
    getServerSnapshot: view.getInitialState,
    getSnapshot,
    register(id: string) {
      stack.push(id);
      publish();

      return () => {
        const index = stack.lastIndexOf(id);
        if (index === -1) return;

        stack.splice(index, 1);
        schedulePublication(publish);
      };
    },
    subscribe: view.subscribe,
  };
}

export const modalStackStore = createModalStackStore();
