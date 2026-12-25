import { createStore } from "@sigo/state";

// Which Spaces are open on the Computers page, for this app session. It lives outside the page because the phone tab
// and the iPad sidebar are different trees, and a resize or a trip to another tab must not fold what a person opened.
const spaceFolds = createStore<ReadonlyMap<string, boolean>>(() => new Map(), { register: true });

export { spaceFolds };

export function setSpaceOpen(key: string, open: boolean): void {
  spaceFolds.setState(new Map(spaceFolds.getState()).set(key, open), true);
}
