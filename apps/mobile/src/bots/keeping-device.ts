import { Platform } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";

/** The device that keeps what the computer of a Bot does not have yet, as in `Kept on this iPhone`. */
export function keepingDevice(): string {
  if (Platform.OS !== "ios") return "this phone";
  return mobileDeviceLabel().kind === "tablet" ? "this iPad" : "this iPhone";
}
