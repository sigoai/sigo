import { z } from "zod";

function isHttpOrigin(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && /^https?:$/.test(url.protocol) && url.origin === value;
}

/**
 * Launch configuration a development Desktop reads once at startup (`sigo-native` `launch.rs`).
 * Both sides are strict and tested against
 * `apps/desktop/ext/sigo-native/tests/fixtures/dev-launch.json`.
 */
export const desktopLaunchSchema = z.strictObject({
  /** Origin that serves Web surfaces. */
  webOrigin: z.string().refine(isHttpOrigin, "expected an http(s) origin"),
  /** Keep Web storage for this instance, or in memory for a disposable one. */
  webData: z.enum(["instance", "ephemeral"]),
});

export type DesktopLaunch = z.infer<typeof desktopLaunchSchema>;

export function desktopLaunchEnvironment(launch: DesktopLaunch): { SIGO_DEV_LAUNCH: string } {
  return { SIGO_DEV_LAUNCH: JSON.stringify(desktopLaunchSchema.parse(launch)) };
}
