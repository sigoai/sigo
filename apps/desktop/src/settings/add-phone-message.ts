import type { PhonePairingSnapshot } from "sigo-native";

export function phonePairingMessage(snapshot: PhonePairingSnapshot, signingIn: boolean): string {
  switch (snapshot.phase) {
    case "checking":
      return "Checking your Account and this Computer...";
    case "signedOut":
      return signingIn
        ? "Finish signing in in your browser."
        : "Sign in to add a phone to this Computer.";
    case "sessionExpired":
      return "Your Account session expired. Sign in again to continue.";
    case "linkRequired":
      return "Link this Computer to your Account to continue.";
    case "accountMismatch":
      return "This Computer is linked to a different Account or Service. Sign in to the linked Account on its Service.";
    case "hostUnavailable":
      return "This Computer is unavailable. Check that Sigo is running and try again.";
    case "reconnecting": {
      if (!snapshot.retryAvailable)
        return "Reconnecting to this Computer to check the phone connection...";
      return snapshot.approvalPending
        ? "Could not check this approval request. You can also check Inbox for the latest status."
        : "Could not check the phone connection. Check that Sigo is running on this Computer.";
    }
    case "outcomeUnavailable":
      return "Could not confirm whether your phone was added. Check Account and devices or Inbox.";
    case "serviceUnavailable":
      return "The Account Service is unavailable. Check your connection and try again.";
    case "updateRequired":
      return "Update Sigo on this Computer, then try again.";
    case "pending":
      return "Match this code on your phone before approving. You can also approve this request from Inbox.";
    case "denied":
      return "The request was declined. To try again, restore the phone in Account and devices and get a new code.";
    case "cancelled":
      return "The request was cancelled. Get a new code to try again.";
    case "revoked":
      return "This phone's access was revoked. Restore it in Account and devices before trying again.";
    case "failed":
      return "Could not finish adding your phone. Try again.";
    case "expired":
      return "This QR code is no longer available. Get a new code to continue.";
    case "ready":
      return "Create a single-use QR code for this Account and Computer.";
    case "creating":
      return "Creating your QR code...";
    case "waiting":
      return "Open Sigo and scan this code from Add computer. If you need Sigo, install it from the App Store on iPhone or Google Play on Android, then scan again.";
    case "added":
      return "";
  }
}
