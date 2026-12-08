import { useWorkbench } from "../workbench/workbench-context.ts";
import {
  defaultSection,
  resolveSection,
  settingsLink,
  type SettingsSection,
} from "./settings-links.ts";

/**
 * Link for opening the settings dialog in the workbench; defaults to this shell's default section ("general" on desktop, "appearance" in browser).
 * Settings overlay the current page and return to the previous place on close, so no origin tracking is needed. Only usable inside the workbench, reading the shell from WorkbenchContext.
 */
export function useSettingsLink(section?: SettingsSection) {
  const { host, localEnvironmentId } = useWorkbench();
  const shell = { host, local: localEnvironmentId !== undefined };
  return settingsLink(section ? resolveSection(section, shell) : defaultSection(shell));
}
