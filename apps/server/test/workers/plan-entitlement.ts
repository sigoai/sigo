export { WorkspaceGrants } from "../../src/api.ts";
import { RecordingEmailSender } from "@sigo/notifications/email";
import { createPlanWorkspaceEntitlement, type WorkspacePlanTier } from "@sigo/workspaces/server";
import { z } from "zod";

import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "../../src/api.ts";

export { CloudEnvironmentDO, CollabRoom, ExplainerStore, WorkspaceStore } from "../../src/api.ts";

// Test-only Worker entry: the official API Worker with a plan-based `WorkspaceEntitlement` (Free by default, switchable
// per account or globally to Pro/Max via `/__test/plan`) plus the recording `EmailSender`, so Seam 1 API tests verify
// every per-person ownership and join quota rule end to end. Built to `dist/test-plan/` and never deployed.

const SENT_EMAILS_PATH = "/__test/sent-emails";
const SET_PLAN_PATH = "/__test/plan";

const planTierSchema = z.enum(["free", "pro", "max"]);
const setPlanBodySchema = z.object({
  accountId: z.string().min(1).optional(),
  plan: planTierSchema,
});

const recorder = new RecordingEmailSender();
const accountPlans = new Map<string, WorkspacePlanTier>();
let defaultPlan: WorkspacePlanTier = "free";

const planEntitlement = createPlanWorkspaceEntitlement(
  (accountId) => accountPlans.get(accountId) ?? defaultPlan,
);

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  async fetch(request, env, context) {
    const { pathname } = new URL(request.url);
    if (pathname === SENT_EMAILS_PATH) return Response.json(recorder.sent);
    if (pathname === SET_PLAN_PATH && request.method === "PUT") {
      const parsed = setPlanBodySchema.safeParse(await request.json());
      if (!parsed.success) return Response.json({ error: "invalid_plan" }, { status: 400 });
      if (parsed.data.accountId) {
        accountPlans.set(parsed.data.accountId, parsed.data.plan);
      } else {
        defaultPlan = parsed.data.plan;
      }
      return Response.json({ ok: true });
    }
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      workspaceEntitlement: planEntitlement,
      emailSender: recorder,
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
