import { createStore } from "@sigo/state";

interface TerminalsPlace {
  /** The key of the one Space that the first page shows; undefined shows them all. */
  readonly chosen: string | undefined;
  /** The computer the person looks at. Only that one is asked for access. */
  readonly front: string | undefined;
  /** What `front` needs before it opens is on the screen, if it needs something. */
  readonly opening: boolean;
}

/** For this session of the app. */
export const terminalsSpaceStore = createStore<TerminalsPlace>(
  () => ({ chosen: undefined, front: undefined, opening: false }),
  { register: true },
);

/** `environmentId` is the computer of the Space. */
export function chooseSpace(key?: string, environmentId?: string): void {
  terminalsSpaceStore.setState({ chosen: key, front: environmentId, opening: false });
}

/** Goes to one computer: it is connected, or asked for access. */
export function showComputer(id: string): void {
  terminalsSpaceStore.setState({ chosen: undefined, front: id, opening: true });
}
