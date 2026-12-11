import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { validateStoredDeviceTrust } from "@sigo/access/server";
import { validateStoredConnectorVault } from "@sigo/connectors/server";
import { validateStoredRelayIdentity } from "@sigo/environment/server";

import { botsSqlitePath } from "./bot-state.ts";

/** Both hosts use the same stores. Adopt them in place while holding the legacy Environment lock. */
export async function adoptDesktopState(stateDirectory: string): Promise<void> {
  const marker = join(stateDirectory, "desktop-adoption-v1");
  if (existsSync(marker)) return;
  const hasDeviceTrust = validateStoredDeviceTrust(stateDirectory);
  const existingEnvironmentId = await validateStoredRelayIdentity(stateDirectory, hasDeviceTrust);
  validateStoredConnectorVault(
    stateDirectory,
    botsSqlitePath(stateDirectory),
    existingEnvironmentId,
  );
  // The empty marker is published atomically. No rows or key files are copied or replaced.
  writeFileSync(marker, "", { flag: "wx", mode: 0o600, flush: true });
}
