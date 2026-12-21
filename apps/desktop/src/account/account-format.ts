/** Formats the CLI-linked notice copy matching `DeskDevices` (`account=cliLinked`). */
export function formatCliLinkedNotice(accountName: string): string {
  const trimmed = accountName.trim();
  if (trimmed.length > 0) {
    return `Already linked to ${trimmed} with sigo computer link. Sign in to manage it here.`;
  }
  return "Already linked with sigo computer link. Sign in to manage it here.";
}

/** Formats the server provenance line matching `DeskDevices` (`DP-047`). */
export function formatServerDescription(official: boolean, serverHost: string): string {
  if (official) {
    return "Official · accounts and relay run on Sigo's service";
  }
  return serverHost ? `${serverHost} · self-hosted server` : "Self-hosted server";
}

/** Formats inline sign-in failure body copy matching `DeskDevices` (`account=failed`). */
export function formatFailureDescription(failureCode: string): string {
  switch (failureCode) {
    case "state_mismatch":
      return "The sign-in callback did not match this request. Try signing in again.";
    case "keychain_denied":
      return "Sigo could not save your session to Keychain. Unlock Keychain, then try again.";
    case "browser_unavailable":
      return "Sigo could not open your browser. Select Open browser again.";
    case "request_expired":
      return "This request expired. Start a new sign-in.";
    case "service_update_required":
      return "Ask your Service administrator to update the server, then try again.";
    case "desktop_update_required":
      return "Update Sigo Desktop in Settings, then try signing in again.";
    case "service_unreachable":
      return "Could not reach the Account service. Check your connection, then try again.";
    default:
      return "The browser did not return to Sigo. Check your connection, then try again.";
  }
}
