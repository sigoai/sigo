import { afterEach, describe, expect, it, vi } from "vitest";

const platformMock = vi.hoisted(() => ({
  OS: "ios" as "ios" | "android",
}));

const deviceMock = vi.hoisted(() => ({
  DeviceType: { PHONE: 1, TABLET: 2 },
  deviceType: 1 as number | null,
  modelName: null as string | null,
}));

vi.mock("react-native", () => ({ Platform: platformMock }));
vi.mock("expo-device", () => deviceMock);

import { mobileDeviceLabel } from "./device-label.ts";

describe("mobileDeviceLabel", () => {
  afterEach(() => {
    platformMock.OS = "ios";
    deviceMock.deviceType = deviceMock.DeviceType.PHONE;
    deviceMock.modelName = null;
  });

  it("falls back to Android phone on Android when modelName is unavailable", () => {
    platformMock.OS = "android";
    deviceMock.modelName = null;
    expect(mobileDeviceLabel()).toEqual({ name: "Android phone", kind: "phone" });
  });

  it("falls back to iPhone on iOS when modelName is unavailable", () => {
    platformMock.OS = "ios";
    deviceMock.modelName = null;
    expect(mobileDeviceLabel()).toEqual({ name: "iPhone", kind: "phone" });
  });

  it("uses the reported model name and tablet kind when available", () => {
    platformMock.OS = "ios";
    deviceMock.modelName = "iPad Pro";
    deviceMock.deviceType = deviceMock.DeviceType.TABLET;
    expect(mobileDeviceLabel()).toEqual({ name: "iPad Pro", kind: "tablet" });
  });
});
