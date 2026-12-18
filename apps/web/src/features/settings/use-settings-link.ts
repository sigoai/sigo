import { useEnvironmentContext } from "../environment/environment-context.ts";
import {
  defaultSection,
  resolveSection,
  settingsLink,
  type SettingsSection,
} from "./settings-links.ts";

/**
 * Link for opening the settings dialog in the workbench; defaults to this shell's default section ("general" on desktop, "appearance" in browser).
 * Settings overlay the current page and return to the previous place on close, so no origin tracking is needed. Only usable inside the workbench, reading the shell from EnvironmentContext.
 */
export function useSettingsLink(section?: Exclude<SettingsSection, "tokens">) {
  const { host, localEnvironmentId } = useEnvironmentContext();
  // These links never target `tokens`, so whether tokens are available does not change where they lead.
  const shell = { host, local: localEnvironmentId !== undefined, tokens: false };
  return settingsLink(section ? resolveSection(section, shell) : defaultSection(shell));
}
