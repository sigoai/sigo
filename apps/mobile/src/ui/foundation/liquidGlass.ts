// Liquid Glass availability check: system glass starts at iOS 26; iOS < 26 and Android fall back to solid `float`.
// Pure function without importing react-native; callers pass RN `Platform` and tests can pass arbitrary versions.
// Sigo adds no glass customization beyond "Reduce Transparency", leaving accessibility fallback to system glass.

export interface PlatformInfo {
  readonly OS: string;
  readonly Version: string | number;
}

export function supportsLiquidGlass({ OS, Version }: PlatformInfo): boolean {
  return OS === "ios" && Number.parseInt(String(Version), 10) >= 26;
}
