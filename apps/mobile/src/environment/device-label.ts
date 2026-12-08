import type { DeviceLabel } from "@sigo/access/contract";
import { DeviceType, deviceType, modelName } from "expo-device";
import { Platform } from "react-native";

/** Device name and kind reported to the computer (e.g. "iPhone 17 Pro"), used in the device list and "new device connected" notices. */
export function mobileDeviceLabel(): DeviceLabel {
  const fallback = Platform.OS === "ios" ? "iPhone" : "Android phone";
  return {
    name: (modelName ?? fallback).slice(0, 64),
    kind: deviceType === DeviceType.TABLET ? "tablet" : "phone",
  };
}
