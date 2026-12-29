import { createStore } from "@sigo/state";

/** The key of the one Space that the first page shows, for this session of the app; undefined shows them all. */
export const terminalsSpaceStore = createStore<{ readonly chosen: string | undefined }>(
  () => ({ chosen: undefined }),
  { register: true },
);
