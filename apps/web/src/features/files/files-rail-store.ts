import { createStore } from "@sigo/state";

export type FilesRailTab = "files" | "changes";

/** The tab of the Files rail, until the page is loaded again. */
export const filesRailTab = createStore<{ readonly tab: FilesRailTab }>(() => ({ tab: "files" }));
