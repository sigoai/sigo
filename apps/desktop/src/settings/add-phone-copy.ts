import type { PhonePairingSnapshot } from "sigo-native";

export interface PhonePairingCopy {
  readonly title: string;
  readonly detail?: string;
}

/** One heading and at most one sentence for every step (Decisions 0161 and 0167). */
export function phonePairingCopy(
  snapshot: PhonePairingSnapshot,
  signingIn: boolean,
): PhonePairingCopy {
  switch (snapshot.phase) {
    case "checking":
      return { title: "Checking this computer…" };
    case "signedOut":
      return signingIn
        ? { title: "Finish in your browser", detail: "Come back here when you're done" }
        : { title: "Sign in first", detail: "Your account is how a phone finds this computer" };
    case "sessionExpired":
      return { title: "Your sign-in expired", detail: "Sign in again to add a phone" };
    case "linkRequired":
      return {
        title: "This computer isn't linked to your account",
        detail: "Link it, so your phone can find it",
      };
    case "accountMismatch":
      return {
        title: "This computer belongs to another account",
        detail: "Sign in with that account to add a phone",
      };
    case "hostUnavailable":
      return {
        title: "Sigo didn't answer on this computer",
        detail: "Check that it is running, then try again",
      };
    case "reconnecting":
      if (!snapshot.retryAvailable) return { title: "Checking on your phone…" };
      return snapshot.approvalPending
        ? { title: "Couldn't check this request", detail: "Devices has the latest" }
        : { title: "Couldn't check on your phone", detail: "Check that Sigo is running here" };
    case "outcomeUnavailable":
      return {
        title: "Couldn't tell if your phone was added",
        detail: "Look for it in Devices",
      };
    case "serviceUnavailable":
      return { title: "Couldn't reach your account", detail: "Check your network, then try again" };
    case "updateRequired":
      return { title: "Update Sigo on this computer", detail: "Then you can add a phone" };
    case "pending":
      return {
        title: `${snapshot.deviceName || "A phone"} wants to connect`,
        detail: "Approve only if its screen shows this code.",
      };
    case "denied":
      return {
        title: "This phone was denied",
        detail: "If that was a mistake, restore it in Devices first",
      };
    case "cancelled":
      return { title: "The phone stopped asking", detail: "Get a new code to try again" };
    case "revoked":
      return { title: "This phone was revoked", detail: "Restore it in Devices first" };
    case "failed":
      return { title: "Couldn't add your phone" };
    case "expired":
      return { title: "This code expired" };
    case "ready":
      return {
        title: `Add a phone to ${snapshot.target.computer}`,
        detail: `It signs in as ${snapshot.target.account} on ${snapshot.target.service}`,
      };
    case "creating":
      return { title: "Making your code…" };
    case "waiting":
      return {
        title: "Scan this with Sigo on your phone",
        detail: `It signs in as ${snapshot.target.account} and connects to ${snapshot.target.computer}.`,
      };
    case "added":
      return { title: `${snapshot.deviceName || "Your phone"} is connected` };
  }
}
