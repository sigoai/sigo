import { deleteDeviceKeys, deviceKeyEnvironments } from "../environment/device-key.ts";
import { authorizeWebEnvironment } from "../security/access-scopes.ts";

/**
 * Deletes this browser's device keys of a Service, `known` ones even when the keys cannot be listed. Call it once the
 * Service scope is closed: before that, a tab that reconnects without a key would create one and enroll this browser again.
 */
export async function forgetDeviceKeys(
  origin: string,
  known: readonly string[] = [],
): Promise<void> {
  const listed = await deviceKeyEnvironments(origin).catch(() => {
    // The known keys still go.
    return [];
  });
  const held = [...new Set([...known, ...listed])];
  await deleteDeviceKeys(origin, held);
  // The next key is a new device: a refusal recorded for the old one does not apply to it.
  await Promise.all(
    held.map((environmentId) =>
      authorizeWebEnvironment({ origin, environmentId }).catch(() => {
        // The computer stays closed here; Reconnect on its page opens it.
      }),
    ),
  );
}
