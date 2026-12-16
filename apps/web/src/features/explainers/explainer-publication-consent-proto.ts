import {
  createDaemonRpcClient,
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
  isDaemonRpcError,
  StatusCode,
} from "@sigo/daemon-protocol";
import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";
import { z } from "zod";

export const PUBLICATION_CONSENT_PATH = "/api/explainers/publication-consent";
export const PUBLICATION_CONSENT_DECISION_PATH = "/api/explainers/publication-consent/decide";

export const publicationConsentSchema = z.object({
  pending: z
    .object({
      id: z.uuid(),
      title: z.string().min(1).max(240),
      terminalCoreId: z.string().optional(),
      terminalAddress: z.string().optional(),
      mac: z.boolean(),
    })
    .optional(),
});

export const publicationConsentChoiceSchema = z.enum(["upload", "keep-local"]);
export type ConsentChoice = z.infer<typeof publicationConsentChoiceSchema>;

const decisionSchema = z.object({ id: z.uuid(), choice: publicationConsentChoiceSchema });

function reply(status: number, body: object): ChannelRead {
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode(JSON.stringify(body));
      },
    },
  };
}

export async function openPublicationConsentRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const options = signal ? { signal } : undefined;
  try {
    if (path === PUBLICATION_CONSENT_PATH) {
      const { pending } = await rpc.unary(
        ExplainerPublicationService.method.getPublicationConsent,
        {},
        options,
      );
      return reply(200, publicationConsentSchema.parse({ pending }));
    }
    const decision = decisionSchema.safeParse(body);
    if (!decision.success) return reply(400, { error: "invalid_request" });
    await rpc.unary(
      ExplainerPublicationService.method.decidePublicationConsent,
      {
        id: decision.data.id,
        choice:
          decision.data.choice === "upload"
            ? DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO
            : DecidePublicationConsentRequest_Choice.KEEP_ON_COMPUTER,
      },
      options,
    );
    return reply(200, {});
  } catch (error) {
    if (isDaemonRpcError(error)) {
      if (error.status === StatusCode.NOT_FOUND || error.status === StatusCode.UNIMPLEMENTED)
        return reply(404, { error: "request_unavailable" });
      if (
        error.status === StatusCode.PERMISSION_DENIED ||
        error.status === StatusCode.UNAUTHENTICATED
      )
        return reply(403, { error: "permission_denied" });
    }
    return reply(503, { error: "publication_consent_unavailable" });
  } finally {
    rpc.dispose();
  }
}
