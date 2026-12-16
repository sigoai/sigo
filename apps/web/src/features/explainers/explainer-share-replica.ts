import { EXPLAINER_SHARE_COLLECTION, explainerShareReplicaSchema } from "@sigo/explainers/contract";
import { defineWorkspaceCollection } from "@sigo/workspaces/client";

export const explainerShareCollection = defineWorkspaceCollection({
  name: EXPLAINER_SHARE_COLLECTION,
  schema: explainerShareReplicaSchema,
  getKey: (row) => row.id,
});
