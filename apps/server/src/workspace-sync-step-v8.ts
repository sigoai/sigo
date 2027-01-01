import { PROJECT_EVENTS_COLLECTION, projectEventSchema } from "@sigo/workspaces/contract";
import type { SyncContractStep } from "@sigo/workspaces/server";

const event = {
  id: "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa",
  projectId: "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
  actorAccountId: "ada",
  actorName: "Ada",
  createdAt: 1,
  fromValue: null,
};

/** v8 ignores the new collection. Its Project Activity only understands the earlier event kinds. */
export const PROJECT_OUTCOMES_STEP: SyncContractStep = {
  from: 8,
  collections: {
    [PROJECT_EVENTS_COLLECTION]: {
      toOlder: (raw) => {
        const row = projectEventSchema.parse(raw);
        if (row.kind.startsWith("outcome_")) return null;
        const { ordinal: _ordinal, ...older } = row;
        return older;
      },
      examples: [
        { ...event, kind: "name", toValue: "Payments", ordinal: 2 },
        { ...event, kind: "outcome_added", toValue: "Receipt" },
      ],
    },
  },
  mutations: {},
};
