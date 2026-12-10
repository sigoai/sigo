import { RecordingEmailSender } from "@sigo/notifications/email";

import { handleApiRequest, sweepApi, type ApiEnv, type RelayControlPort } from "../../src/api.ts";

export { CloudEnvironmentDO } from "../../src/api.ts";

// Test-only Worker entry: the official API Worker with a recording `EmailSender`, so API tests can read the emails a
// route sent (recipient, subject, bodies, links). Built to `dist/test-email/` and never deployed; production has no
// switch that reaches this sender. The recorder lives for the life of the Worker isolate.

/** Test-only route listing every recorded email as JSON (mirrored in `test/service.ts`). */
const SENT_EMAILS_PATH = "/__test/sent-emails";

const recorder = new RecordingEmailSender();

interface Env extends ApiEnv {
  RELAY_CONTROL: RelayControlPort;
}

export default {
  fetch(request, env, context) {
    if (new URL(request.url).pathname === SENT_EMAILS_PATH) return Response.json(recorder.sent);
    return handleApiRequest(request, env, env.RELAY_CONTROL, {
      emailSender: recorder,
      waitUntil: (promise) => context.waitUntil(promise),
    });
  },

  scheduled(_controller, env, context) {
    context.waitUntil(sweepApi(env));
  },
} satisfies ExportedHandler<Env>;
