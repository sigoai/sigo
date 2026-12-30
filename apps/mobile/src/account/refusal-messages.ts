// Why a computer refuses this phone, in words for the person.
import type { ComputerRefusal } from "../environment/open-computer.ts";

export const refusalMessages: Record<ComputerRefusal, string> = {
  not_in_account: "This computer is no longer linked to your account.",
  grant_rejected:
    "This computer did not accept this device's access credentials. Go back and try again.",
  device_revoked:
    "This phone was revoked on the computer. If that was a mistake, find it there with sigo device list, run sigo device restore <device>, then reconnect.",
  approval_denied:
    "The computer denied this phone's access request. If that was a mistake, find it there with sigo device list, run sigo device restore <device>, then reconnect.",
};
