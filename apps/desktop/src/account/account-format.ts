const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

/** Under your name: how you signed in, and the server when it is your own. */
export function formatAccountSource(account: {
  readonly provider: string;
  readonly accountEmail: string;
  readonly official: boolean;
  readonly serverHost: string;
}): string {
  const source = PROVIDER_NAMES[account.provider.toLowerCase()] ?? account.accountEmail;
  return [source, account.official ? "" : account.serverHost].filter(Boolean).join(" · ");
}

/** `sigo computer link` linked this computer before anyone signed in here. */
export function formatCliLinkedNotice(accountName: string): string {
  const name = accountName.trim();
  return name
    ? `This computer is already linked to ${name}`
    : "This computer is already linked to an account";
}

/** Why the last sign-in ended, and what to do when `Try again` alone is not enough. */
export function formatFailureDescription(failureCode: string): string {
  switch (failureCode) {
    case "keychain_denied":
      return "macOS didn't let Sigo save your sign-in. Unlock Keychain first";
    case "browser_unavailable":
      return "Sigo couldn't open your browser";
    case "request_expired":
      return "That took too long, so the sign-in expired";
    case "service_update_required":
      return "This server is too old for this app. Ask whoever runs it to update it";
    case "desktop_update_required":
      return "This version of Sigo is too old to sign in. Update it in General";
    case "service_unreachable":
      return "Couldn't reach the server. Check your network";
    default:
      return "The browser didn't come back to Sigo";
  }
}
