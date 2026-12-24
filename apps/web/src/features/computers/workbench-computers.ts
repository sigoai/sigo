import { workbenchComputers, type EnvironmentOrigin } from "@sigo/relay/contract";

/** Test builds count as development builds: their computers run from state directories of their own. */
function isDevelopmentBuild(): boolean {
  return import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1";
}

/**
 * The computers of the account list that this build offers outside Settings (ADR-0100). Every page, picker, and sidebar
 * reads the list through this; the quota, account deletion, and a computer looked up by its ID use the whole list.
 */
export function shownComputers<T extends { readonly origin?: EnvironmentOrigin | undefined }>(
  computers: readonly T[],
): T[] {
  return workbenchComputers(computers, isDevelopmentBuild());
}
