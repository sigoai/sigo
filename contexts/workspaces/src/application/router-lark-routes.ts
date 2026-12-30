import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import { implement, type Router } from "@orpc/server";
import type { LarkFailure } from "@sigo/accounts/contract";
import { z } from "zod";

import { workspacesContract, type WorkspacesContract } from "../contract.ts";
import { findWorkspace } from "../infrastructure/workspace-queries.ts";
import { requireAccount, type WorkspacesContext } from "./router-context.ts";

type Inputs = InferContractRouterInputs<WorkspacesContract["lark"]>;
type Outputs = InferContractRouterOutputs<WorkspacesContract["lark"]>;
type Failure =
  | { error: LarkFailure; status: 400 | 403 | 409 }
  | { code: "LARK_REVIEW_CHANGED" | "LARK_ADDRESS_TAKEN" };

function failed(result: object): result is Failure {
  return "code" in result || ("status" in result && typeof result.status === "number");
}
export type LarkPort = {
  [K in keyof Inputs]: (input: Inputs[K]) => Promise<Outputs[K] | Failure | undefined>;
};

const os = implement(workspacesContract).$context<WorkspacesContext>();
const owner = os.use(requireAccount).use(async ({ context, next, errors }, input) => {
  const { accountId, db, lark } = context;
  const target = z.object({ id: z.string() }).safeParse(input);
  if (
    !target.success ||
    !lark ||
    (await findWorkspace(db, accountId, target.data.id))?.role !== "owner"
  )
    throw errors.NOT_FOUND();
  const settings = await lark(accountId);
  if (!settings) throw errors.NOT_FOUND();
  return next({ context: { settings } });
});

function operation<K extends keyof Inputs>(name: K) {
  return async ({
    context,
    input,
    errors,
  }: {
    context: { settings: LarkPort };
    input: Inputs[K];
    errors: import("@orpc/server").ORPCErrorConstructorMap<
      import("../contract/lark-api.ts").LarkErrors
    >;
  }): Promise<Outputs[K]> => {
    const result = await context.settings[name](input);
    if (!result) throw errors.NOT_FOUND();
    if (failed(result)) {
      if ("code" in result) throw errors[result.code]();
      if (result.status === 400) throw errors.LARK_INVALID({ data: result.error });
      if (result.status === 403) throw errors.LARK_SIGN_IN_AGAIN({ data: result.error });
      throw errors.LARK_CONFLICT({ data: result.error });
    }
    return result;
  };
}

export const larkRoutes: Router<WorkspacesContract["lark"], WorkspacesContext> = {
  read: owner.lark.read.handler(operation("read")),
  start: owner.lark.start.handler(operation("start")),
  rotate: owner.lark.rotate.handler(operation("rotate")),
  confirm: owner.lark.confirm.handler(operation("confirm")),
  cancel: owner.lark.cancel.handler(operation("cancel")),
  address: owner.lark.address.handler(operation("address")),
  review: owner.lark.review.handler(operation("review")),
  enable: owner.lark.enable.handler(operation("enable")),
  automatic: owner.lark.automatic.handler(operation("automatic")),
  changes: owner.lark.changes.handler(operation("changes")),
  change: owner.lark.change.handler(operation("change")),
};
