import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement, ORPCError } from "@orpc/server";

import { EXPLAINERS_PATH } from "./contract.ts";
import type { PostFollowUpComment } from "./follow-up-comment-contract.ts";
import {
  followUpContract,
  type FollowUp,
  type FollowUpList,
  type FollowUpResult,
  type ReadFollowUp,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";

export type FollowUpWriteMode = "enqueue" | "retarget" | "reply";

interface FollowUpApi {
  list(id: string): Promise<FollowUpResult<FollowUpList>>;
  enqueue(input: SignedFollowUp, mode: FollowUpWriteMode): Promise<FollowUpResult<FollowUp>>;
  withdraw(input: WithdrawFollowUp): Promise<FollowUpResult<FollowUp>>;
  markRead(input: ReadFollowUp): Promise<FollowUpResult<FollowUp>>;
  postComment(input: PostFollowUpComment): Promise<FollowUpResult<FollowUp>>;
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
      const result = await context.enqueue(input, "enqueue");
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    retarget: os.retarget.handler(async ({ context, input, errors }) => {
      const result = await context.enqueue(input, "retarget");
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    reply: os.reply.handler(async ({ context, input, errors }) => {
      const result = await context.enqueue(input, "reply");
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    withdraw: os.withdraw.handler(async ({ context, input, errors }) => {
      const result = await context.withdraw(input);
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    markRead: os.markRead.handler(async ({ context, input, errors }) => {
      const result = await context.markRead(input);
      if (!result.ok) throw errors[result.code]();
      return result.value;
    }),
    postComment: os.postComment.handler(async ({ context, input, errors }) => {
      const result = await context.postComment(input);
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
