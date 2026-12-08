import type { DeviceLabel } from "@sigo/access/contract";

// Browser name and kind self-reported to the Environment: coarsely inferred from User-Agent as Browser and OS for identification in the device list and "New device connected" notices.

function browserName(userAgent: string) {
  if (/Edg\//.test(userAgent)) return "Edge";
  if (/Firefox\/|FxiOS\//.test(userAgent)) return "Firefox";
  if (/Chrome\/|CriOS\//.test(userAgent)) return "Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return "Browser";
}

function systemName(userAgent: string) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return "iOS";
  if (/Android/.test(userAgent)) return "Android";
  if (/CrOS/.test(userAgent)) return "ChromeOS";
  if (/Mac OS X|Macintosh/.test(userAgent)) return "macOS";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Linux/.test(userAgent)) return "Linux";
  return undefined;
}

export function browserDeviceLabel(userAgent: string = navigator.userAgent): DeviceLabel {
  const system = systemName(userAgent);
  const browser = browserName(userAgent);
  return { name: system ? `${browser} · ${system}` : browser, kind: "browser" };
}
