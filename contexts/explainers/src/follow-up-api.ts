import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement, ORPCError } from "@orpc/server";

import { EXPLAINERS_PATH } from "./contract.ts";
import {
  followUpContract,
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";

interface FollowUpApi {
  list(id: string): Promise<FollowUpResult<FollowUpList>>;
  enqueue(input: SignedFollowUp, retarget: boolean): Promise<FollowUpResult<FollowUp>>;
  withdraw(input: WithdrawFollowUp): Promise<FollowUpResult<FollowUp>>;
}

const os = implement(followUpContract).$context<FollowUpApi>();
const handler = new OpenAPIHandler(
  os.router({
    list: os.list.handler(async ({ context, input, errors }) => {
      const result = await context.list(input.id);
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    enqueue: os.enqueue.handler(async ({ context, input, errors }) => {
      const result = await context.enqueue(input, false);
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    retarget: os.retarget.handler(async ({ context, input, errors }) => {
      const result = await context.enqueue(input, true);
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    withdraw: os.withdraw.handler(async ({ context, input, errors }) => {
      const result = await context.withdraw(input);
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
  }),
);

export async function handleFollowUpRequest(
  request: Request,
  context: FollowUpApi,
): Promise<Response> {
  const result = await handler.handle(request, { prefix: EXPLAINERS_PATH, context });
  if (result.matched) return result.response;
  const error = new ORPCError("NOT_FOUND");
  return Response.json(error.toJSON(), { status: error.status });
}
