import {
  APNS_ENVIRONMENTS,
  liveActivityInstallationPath,
  liveActivityRegisteredSchema,
  type LiveActivityInstallation,
} from "@sigo/notifications/contract";
import { useEffect } from "react";
import { AppState } from "react-native";
import { z } from "zod";

import { readBearer } from "./account/account-client.ts";
import { liveActivityKey, native } from "./live-activity-key.ts";
import { registerLiveActivityWithGateway } from "./push-credential.ts";

const apnsTokenSchema = z.string().regex(/^[0-9a-f]{32,512}$/);
const apnsEnvironmentSchema = z.enum(APNS_ENVIRONMENTS);

// Lock-screen Live Activity (ADR-0007, SIGO-82): one per Account, started and updated by the server gateway via APNs. On mobile:
// 1. Generate an Account-level installation ID and a Live-Activity-only display key, and write the key to the App Group file for Widget decryption;
// 2. Include (installation, displayKey) during push registration for each Environment so it can seal the top item needing attention;
// 3. Register the push-to-start token, per-activity update tokens, and end events with the Service (or official gateway for self-hosted Services);
// 4. Re-register on foregrounding: if the gateway says it ended or counts reached zero, end the local Live Activity (when the app failed to report an update token in time,
//    the gateway cannot send end and stale counts would stay on the lock screen).

async function register(
  service: URL,
  installation: string,
  body: LiveActivityInstallation,
): Promise<Response | undefined> {
  // Self-hosted Service login: register with the official gateway (SIGO-83).
  const viaGateway = await registerLiveActivityWithGateway(service, body);
  if (viaGateway !== undefined) return viaGateway ?? undefined;
  const bearer = await readBearer(service);
  if (!bearer) return;
  return fetch(new URL(liveActivityInstallationPath(installation), service), {
    method: "PUT",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Inspect registration response: true when the gateway explicitly reports this installation has no active Live Activity
 * (ended or counts reached zero). Failures, unrecognized payloads, or legacy Services omitting `active` are treated as unknown and leave local activities untouched.
 */
export async function endedOnGateway(response: Response): Promise<boolean> {
  if (!response.ok) {
    await response.body?.cancel();
    return false;
  }
  const parsed = liveActivityRegisteredSchema.safeParse(await response.json().catch(() => null));
  return parsed.success && parsed.data.active === false;
}

/**
 * Sync this phone's Live Activity tokens to the active Service after sign-in: registers the current push-to-start token on startup,
 * then follows new system-issued tokens, per-activity update tokens, and end events. Failures only drop that single attempt and recover on the next event or app launch.
 */
export function useLiveActivitySync(service: URL | undefined): void {
  useEffect(() => {
    const module = native();
    if (!service || !module) return;
    const environment = apnsEnvironmentSchema.safeParse(module.apnsEnvironment());
    if (!environment.success) return;
    const apnsEnvironment = environment.data;
    let current = true;
    const send = (
      body: Omit<LiveActivityInstallation, "apnsEnvironment" | "development">,
      reconcile = false,
    ) =>
      void liveActivityKey()
        .then(async (key) => {
          if (!current || !key) return;
          const response = await register(service, key.installation, {
            apnsEnvironment,
            ...(__DEV__ && { development: true }),
            ...body,
          });
          if (!response) return;
          if (!reconcile) return response.body?.cancel();
          if ((await endedOnGateway(response)) && current) await module.endActivities();
        })
        .catch(() => undefined);
    const startToken = (token: unknown) => {
      const parsed = apnsTokenSchema.safeParse(token);
      if (parsed.success) send({ startToken: parsed.data });
    };
    const subscriptions = [
      module.addListener("onPushToStartToken", ({ token }) => startToken(token)),
      module.addListener("onActivityToken", ({ token }) => {
        const parsed = apnsTokenSchema.safeParse(token);
        if (parsed.success) send({ activity: { token: parsed.data } });
      }),
      module.addListener("onActivityEnded", () => send({ activity: null })),
    ];
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") send({}, true);
    });
    try {
      module.observeTokens();
      const token = apnsTokenSchema.safeParse(module.pushToStartToken());
      send(token.success ? { startToken: token.data } : {}, true);
    } catch {
      // Native-side errors do not break the app; we just miss the Live Activity token this time.
    }
    return () => {
      current = false;
      foreground.remove();
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [service]);
}
