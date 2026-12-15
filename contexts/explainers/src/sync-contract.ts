import {
  oc,
  type,
  type ContractProcedure,
  type ErrorMap,
  type Meta,
  type Schema,
} from "@orpc/contract";
import type { SyncEvent } from "@sigo/sync-client";
import { z } from "zod";

const since: z.ZodType<{ sinceSeq: number }, { sinceSeq: number }> = z.object({
  sinceSeq: z.number().int().nonnegative(),
});

type EventStream = AsyncIteratorObject<SyncEvent>;
export type ExplainerSyncContract = {
  sync: ContractProcedure<typeof since, Schema<EventStream, EventStream>, ErrorMap, Meta>;
};

export const explainerSyncContract: ExplainerSyncContract = {
  sync: oc.input(since).output(type<EventStream>()),
};
