import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import { z } from "zod";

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
export type PublicationConsent = z.infer<typeof publicationConsentSchema>;

export const publicationConsentChoiceSchema = z.enum(["upload", "keep-local"]);
export type ConsentChoice = z.infer<typeof publicationConsentChoiceSchema>;

const NO_CONSENT: PublicationConsent = {};

export async function readPublicationConsent(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<PublicationConsent> {
  try {
    const { pending } = await rpc.unary(
      ExplainerPublicationService.method.getPublicationConsent,
      {},
      signal ? { signal } : undefined,
    );
    return publicationConsentSchema.parse({ pending });
  } catch (error) {
    if (
      isDaemonRpcError(error) &&
      (error.status === StatusCode.NOT_FOUND ||
        error.status === StatusCode.UNIMPLEMENTED ||
        error.status === StatusCode.PERMISSION_DENIED ||
        error.status === StatusCode.UNAUTHENTICATED)
    )
      return NO_CONSENT;
    throw error;
  }
}

export async function decidePublicationConsent(
  rpc: DaemonRpcClient,
  id: string,
  choice: ConsentChoice,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(
    ExplainerPublicationService.method.decidePublicationConsent,
    {
      id,
      choice:
        choice === "upload"
          ? DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO
          : DecidePublicationConsentRequest_Choice.KEEP_ON_COMPUTER,
    },
    signal ? { signal } : undefined,
  );
}
