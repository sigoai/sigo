import { CONNECTOR_CATALOG } from "./catalog.generated.ts";
import type { ConnectorCatalogEntry, ConnectServicesSettingDetails } from "./types.ts";

export { CONNECTOR_CATALOG } from "./catalog.generated.ts";

export function connectorCatalogEntry(id: string): ConnectorCatalogEntry | undefined {
  return CONNECTOR_CATALOG.find((entry) => entry.id === id);
}

const PRESET_CONNECTORS: Readonly<Record<string, readonly string[]>> = {
  "issue-to-pr": ["github", "linear"],
  "sentry-hotfix": ["sentry", "github"],
  "pr-acceptance": ["github"],
};

/** The connectors to offer when a Bot preset is first run, as far as this release lists them. */
export function recommendedConnectorsForPreset(preset: string): readonly string[] {
  const wanted = PRESET_CONNECTORS[preset];
  if (!wanted) return CONNECTOR_CATALOG.map((entry) => entry.id);
  return wanted.filter((id) => connectorCatalogEntry(id) !== undefined);
}

/**
 * Build the `SettingDecisionPayload` shape (matching `@sigo/bots/contract` `settingKind: "connect"`)
 * for first-run onboarding or conversational `"connect services"` prompts (reusable by Stage 5 Routines).
 */
export function buildConnectServicesSettingPayload(input: {
  readonly preset?: string | undefined;
  readonly connectorIds?: readonly string[] | undefined;
  readonly requestedBy?: "onboarding" | "conversation" | undefined;
}): {
  readonly title: string;
  readonly prompt: string;
  readonly settingKind: "connect";
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly details: ConnectServicesSettingDetails;
} {
  const connectorIds =
    input.connectorIds && input.connectorIds.length > 0
      ? input.connectorIds
      : recommendedConnectorsForPreset(input.preset ?? "blank");

  const prompt =
    input.preset === "sentry-hotfix"
      ? "Connect the services below so I can triage alerts and open verified hotfix PRs. Credentials stay encrypted on this computer."
      : input.preset === "issue-to-pr"
        ? "Issues -> PRs need to know where to pick up work. Connect a service now; add more in chat anytime."
        : input.preset === "pr-acceptance"
          ? "Connect GitHub so I can inspect pull requests, CI checks, and post delivery evidence after your approval."
          : "Connect the external services you want this Bot to access. Credentials stay encrypted on this computer.";

  return {
    title: "Connect services",
    prompt,
    settingKind: "connect",
    primaryLabel: "Done",
    secondaryLabel: "Later",
    details: {
      connectorIds,
      ...(input.preset !== undefined && { preset: input.preset }),
      ...(input.requestedBy !== undefined && { requestedBy: input.requestedBy }),
    },
  };
}
