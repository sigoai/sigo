import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { authorizeWebEnvironment, webFences } from "./access-scopes.ts";

/**
 * "Not in this account" ends when the account lists the computer: it was linked again, or another
 * account signed in. A revoked or denied device stays closed. Never rejects: a computer whose local
 * data cannot be erased stays closed until the next list.
 */
export async function reopenListedComputers(
  origin: string,
  environmentIds: readonly string[],
): Promise<void> {
  const refused = webFences
    .list()
    .flatMap(({ scope, reason }) =>
      scope.kind === "environment" &&
      scope.origin === origin &&
      environmentIds.includes(scope.environmentId) &&
      reason instanceof RemoteAccessRefused &&
      reason.reason === "not_in_account"
        ? [scope]
        : [],
    );
  await Promise.allSettled(refused.map(authorizeWebEnvironment));
}
