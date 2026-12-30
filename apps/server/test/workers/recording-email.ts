export { WorkspaceGrants } from "../../src/api.ts";
import {
  RecordingEmailSender,
  type EmailDelivery,
  type EmailSender,
  type OutgoingEmail,
} from "@sigo/notifications/email";
import { z } from "zod";

import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "../../src/api.ts";

export { CloudEnvironmentDO, CollabRoom, ExplainerStore, WorkspaceStore } from "../../src/api.ts";

// Test-only Worker entry: the official API Worker with a recording `EmailSender`, so API tests can read the emails a
// route sent (recipient, subject, bodies, links) and switch delivery failures (`failed`, `rate_limited`) to exercise
// rollback paths. Built to `dist/test-email/` and never deployed; production has no switch that reaches this sender.

/** Test-only route listing every recorded email as JSON (mirrored in `test/service.ts`). */
const SENT_EMAILS_PATH = "/__test/sent-emails";
const EMAIL_MODE_PATH = "/__test/email-mode";

const emailModeSchema = z.object({ mode: z.enum(["sent", "failed", "rate_limited"]) });
type EmailMode = z.infer<typeof emailModeSchema>["mode"];

const recorder = new RecordingEmailSender();
let mode: EmailMode = "sent";

const controllableSender: EmailSender = {
  send(email: OutgoingEmail): Promise<EmailDelivery> {
    if (mode === "failed") return Promise.resolve({ status: "failed" });
    if (mode === "rate_limited") return Promise.resolve({ status: "rate_limited" });
    return recorder.send(email);
  },
};

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  async fetch(request, env, context) {
    const { pathname } = new URL(request.url);
    if (pathname === SENT_EMAILS_PATH) return Response.json(recorder.sent);
    if (pathname === EMAIL_MODE_PATH && request.method === "PUT") {
      const parsed = emailModeSchema.safeParse(await request.json());
      if (!parsed.success) return Response.json({ error: "invalid_mode" }, { status: 400 });
      mode = parsed.data.mode;
      return Response.json({ ok: true });
    }
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      emailSender: controllableSender,
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(controller, env, context) {
    context.waitUntil(sweepApi(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
