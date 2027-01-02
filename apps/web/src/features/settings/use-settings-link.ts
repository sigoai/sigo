import { useAccountSignIn } from "../account/account-transport.ts";
import { useOptionalEnvironmentContext } from "../environment/environment-context.ts";
import {
  defaultSection,
  resolveSection,
  settingsLink,
  type SettingsSection,
} from "./settings-links.ts";

/**
 * Link for opening the settings dialog; defaults to this shell's default section ("general" on desktop, "appearance" in browser).
 * Settings overlay the current page and return to the previous place on close, so no origin tracking is needed.
 */
export function useSettingsLink(section?: Exclude<SettingsSection, "tokens">) {
  const environment = useOptionalEnvironmentContext();
  const host = environment?.host ?? false;
  const local = environment?.localEnvironmentId !== undefined;
  const signedIn = useAccountSignIn().kind !== "signed_out";
  const shell = { host, local, tokens: false, signedIn };
  return settingsLink(section ? resolveSection(section, shell) : defaultSection(shell));
}
