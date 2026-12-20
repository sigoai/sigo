/** Formats the `My computers` quota line matching `DeskDevices`. */
export function formatComputerQuota(count: number, quota: number): string {
  if (quota > 0) {
    return `${count} of ${quota} · phones and browsers don't use a slot`;
  }
  return `${count} linked`;
}

/** Formats canonical status text for one computer row. */
export function formatComputerStatusLabel(status: string, isSelf: boolean): string {
  if (isSelf) {
    return "This computer · Online";
  }
  switch (status) {
    case "online":
      return "Online";
    case "pending_approval":
      return "Waiting for approval on this computer";
    case "refused":
      return "This computer refused access";
    case "connecting":
      return "Connecting...";
    default:
      return "Computer offline";
  }
}

/** Formats the verification code line for pending new-device approval (`GLOSSARY.md`). */
export function formatVerificationCode(code: string): string {
  return `Verification code ${code}`;
}

/** Formats the remove-computer confirmation dialog title matching `WebEnvironments` / `DeskDevices`. */
export function formatRemoveComputerTitle(name: string): string {
  return `Remove ${name}?`;
}
