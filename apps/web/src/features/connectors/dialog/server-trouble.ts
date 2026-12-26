import { addServerErrorText } from "@sigo/connectors/headless";
import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";

import { atStart } from "./sign-in-target.ts";
import type { ServerDraft, ServerTrouble } from "./url-step.tsx";

/** What a server that was not added needs next: the draft to go on with, and why. */
export function serverTrouble(
  error: unknown,
  draft: ServerDraft,
  computerName: string,
): { readonly draft: ServerDraft; readonly trouble: ServerTrouble } {
  const address = (text: string) => ({ draft, trouble: { address: text } });
  if (!isDaemonRpcError(error)) return address(unanswered(computerName));
  switch (error.domainCode) {
    case DOMAIN_CODES.SERVER_UNREACHABLE:
      return address(
        `Nothing answers at this address. Check the spelling, and that ${computerName} can reach it.`,
      );
    case DOMAIN_CODES.TOKEN_REQUIRED:
      return {
        draft: { ...draft, signIn: "token" },
        trouble: {
          signIn:
            "The server does not say how to sign in. Paste a token from the people who run it.",
        },
      };
    case DOMAIN_CODES.SIGN_IN_REQUIRED:
      return {
        draft: { ...draft, signIn: "discover" },
        trouble: { signIn: "The server wants you to sign in. Connect again to open its page." },
      };
    case DOMAIN_CODES.AUTH_FAILED:
      return draft.signIn === "token"
        ? {
            draft,
            trouble: {
              token:
                "The server did not accept this token. Check that it has not expired, or ask for a new one.",
            },
          }
        : address(addServerErrorText(error));
    // A lost connection to the computer has no code of its own.
    case "":
      return address(unanswered(computerName));
    default:
      return address(addServerErrorText(error));
  }
}

const unanswered = (computerName: string) =>
  `${atStart(computerName)} did not answer. Nothing was changed. Wake it, then try again.`;
