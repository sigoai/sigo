import { oc, type ContractProcedure, type Meta, type Schema } from "@orpc/contract";
import {
  larkCredentialsSchema,
  larkConfirmSchema,
  larkFailureSchema,
  larkLaunchSchema,
  larkSettingsSchema,
  larkStatusSchema,
} from "@sigo/accounts/contract";
import { z } from "zod";

import { workspaceErrors, type WorkspaceErrorMap } from "./errors.ts";
import { accountIdSchema, workspaceIdSchema } from "./foundation.ts";
import { larkChangeSchema, larkChangesSchema } from "./lark-changes.ts";
import { workspaceAddressSchema } from "./workspace-address.ts";

const id: z.ZodObject<{ id: z.ZodString }> = z.strictObject({ id: workspaceIdSchema });
const read: z.ZodObject<typeof id.shape & { attempt: z.ZodOptional<z.ZodUUID> }> = id.extend({
  attempt: z.uuid().optional(),
});
const cancel: z.ZodObject<typeof id.shape & { attempt: z.ZodUUID }> = id.extend({
  attempt: z.uuid(),
});
const start: z.ZodUnion<
  [
    z.ZodObject<
      typeof id.shape & typeof larkCredentialsSchema.shape & { replace: z.ZodOptional<z.ZodUUID> }
    >,
    typeof cancel,
  ]
> = z.union([id.extend({ ...larkCredentialsSchema.shape, replace: z.uuid().optional() }), cancel]);
// `autoJoin` belongs to a first connection. Replacing an app keeps the Workspace's own setting.
const confirm: z.ZodObject<
  typeof id.shape &
    typeof larkConfirmSchema.shape & {
      replace: z.ZodOptional<z.ZodUUID>;
      autoJoin: z.ZodOptional<z.ZodLiteral<true>>;
    }
> = id.extend({
  ...larkConfirmSchema.shape,
  replace: z.uuid().optional(),
  autoJoin: z.literal(true).optional(),
});
const rotate: z.ZodObject<typeof id.shape & { secret: z.ZodString }> = id.extend({
  secret: larkCredentialsSchema.shape.secret,
});
const saved: z.ZodObject<{ saved: z.ZodLiteral<true> }> = z.object({ saved: z.literal(true) });
// Answers a request for `autoJoin`: whether it is on. The app is connected either way.
const confirmed: z.ZodObject<{
  saved: z.ZodLiteral<true>;
  autoJoin: z.ZodOptional<z.ZodBoolean>;
}> = saved.extend({ autoJoin: z.boolean().optional() });
const cancelled: z.ZodObject<{ cancelled: z.ZodLiteral<true> }> = z.object({
  cancelled: z.literal(true),
});
const settings: z.ZodObject<
  typeof larkSettingsSchema.shape & { address: z.ZodOptional<z.ZodString> }
> = larkSettingsSchema.extend({ address: workspaceAddressSchema.optional() });
const result: z.ZodUnion<[typeof settings, typeof larkStatusSchema]> = z.union([
  settings,
  larkStatusSchema,
]);
const address: z.ZodObject<typeof id.shape & { address: z.ZodString }> = id.extend({
  address: workspaceAddressSchema,
});
const claimed: z.ZodObject<{ address: z.ZodString }> = z.object({
  address: workspaceAddressSchema,
});
const change: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<(typeof larkChangeSchema.options)[0]["shape"] & typeof id.shape>,
    z.ZodObject<(typeof larkChangeSchema.options)[1]["shape"] & typeof id.shape>,
    z.ZodObject<(typeof larkChangeSchema.options)[2]["shape"] & typeof id.shape>,
  ],
  "action"
> = z.discriminatedUnion("action", [
  larkChangeSchema.options[0].extend(id.shape),
  larkChangeSchema.options[1].extend(id.shape),
  larkChangeSchema.options[2].extend(id.shape),
]);
const changed: z.ZodUnion<[typeof saved, z.ZodObject<{ removeAt: z.ZodNullable<z.ZodNumber> }>]> =
  z.union([saved, z.object({ removeAt: z.int().nullable() })]);
const enable: z.ZodObject<typeof id.shape & { pending: z.ZodArray<z.ZodString> }> = id.extend({
  pending: z.array(accountIdSchema).max(200),
});
const automatic: z.ZodObject<typeof id.shape & { autoJoin: z.ZodBoolean }> = id.extend({
  autoJoin: z.boolean(),
});
const review: z.ZodObject<{
  enabled: z.ZodBoolean;
  autoJoin: z.ZodBoolean;
  deadline: z.ZodNullable<z.ZodNumber>;
  members: z.ZodArray<
    z.ZodObject<{
      accountId: z.ZodString;
      name: z.ZodString;
      deadline: z.ZodOptional<z.ZodNumber>;
      status: z.ZodEnum<{ verified: "verified"; pending: "pending"; paused: "paused" }>;
    }>
  >;
}> = z.object({
  enabled: z.boolean(),
  autoJoin: z.boolean(),
  deadline: z.int().nullable(),
  members: z.array(
    z.object({
      accountId: accountIdSchema,
      name: z.string(),
      deadline: z.int().optional(),
      status: z.enum(["verified", "pending", "paused"]),
    }),
  ),
});
export type LarkReview = z.infer<typeof review>;
export type LarkSettings = z.infer<typeof settings>;

const errors: {
  LARK_INVALID: { status: 400; data: typeof larkFailureSchema };
  LARK_CONFLICT: { status: 409; data: typeof larkFailureSchema };
  LARK_SIGN_IN_AGAIN: { status: 403; data: typeof larkFailureSchema };
  LARK_REVIEW_CHANGED: { status: 409 };
  LARK_ADDRESS_TAKEN: { status: 409 };
} = {
  LARK_INVALID: { status: 400, data: larkFailureSchema },
  LARK_CONFLICT: { status: 409, data: larkFailureSchema },
  LARK_SIGN_IN_AGAIN: { status: 403, data: larkFailureSchema },
  LARK_REVIEW_CHANGED: { status: 409 },
  LARK_ADDRESS_TAKEN: { status: 409 },
};
export type LarkErrors = WorkspaceErrorMap & typeof errors;
type Procedure<
  I extends Schema<unknown, unknown>,
  O extends Schema<unknown, unknown>,
> = ContractProcedure<I, O, LarkErrors, Meta>;
export type LarkContract = {
  read: Procedure<typeof read, typeof result>;
  start: Procedure<typeof start, typeof larkLaunchSchema>;
  rotate: Procedure<typeof rotate, typeof saved>;
  confirm: Procedure<typeof confirm, typeof confirmed>;
  cancel: Procedure<typeof cancel, typeof cancelled>;
  address: Procedure<typeof address, typeof claimed>;
  review: Procedure<typeof id, typeof review>;
  enable: Procedure<typeof enable, typeof review>;
  automatic: Procedure<typeof automatic, typeof review>;
  changes: Procedure<typeof id, typeof larkChangesSchema>;
  change: Procedure<typeof change, typeof changed>;
};

const base = oc.errors(workspaceErrors).errors(errors);
const path = "/workspaces/{id}/lark";
export const larkContract: LarkContract = {
  read: base.route({ method: "GET", path }).input(read).output(result),
  start: base.route({ method: "POST", path }).input(start).output(larkLaunchSchema),
  rotate: base.route({ method: "PATCH", path }).input(rotate).output(saved),
  confirm: base.route({ method: "PUT", path }).input(confirm).output(confirmed),
  cancel: base.route({ method: "DELETE", path }).input(cancel).output(cancelled),
  address: base
    .route({ method: "PUT", path: `${path}/address` })
    .input(address)
    .output(claimed),
  review: base
    .route({ method: "GET", path: `${path}/verification` })
    .input(id)
    .output(review),
  enable: base
    .route({ method: "PUT", path: `${path}/verification` })
    .input(enable)
    .output(review),
  automatic: base
    .route({ method: "PATCH", path: `${path}/verification` })
    .input(automatic)
    .output(review),
  changes: base
    .route({ method: "GET", path: `${path}/changes` })
    .input(id)
    .output(larkChangesSchema),
  change: base
    .route({ method: "POST", path: `${path}/changes` })
    .input(change)
    .output(changed),
};
