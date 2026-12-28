import { DOCUMENT_SYNC_COLLECTIONS } from "@sigo/documents/client";
import { TASK_SYNC_COLLECTIONS } from "@sigo/tasks/client";
import { WORKSPACE_CONTENT_SYNC_COLLECTIONS } from "@sigo/workspaces/client";

import { explainerShareCollection } from "../explainers/explainer-share-replica.ts";

/** Everything that Web and Desktop keep of a Workspace on this device. */
export const WORKSPACE_SYNC_COLLECTIONS = [
  ...TASK_SYNC_COLLECTIONS,
  ...DOCUMENT_SYNC_COLLECTIONS,
  ...WORKSPACE_CONTENT_SYNC_COLLECTIONS,
  explainerShareCollection,
];
