import { FIRST_PARTY_CONNECTOR_MANIFESTS } from "./first-party-manifests.ts";
import type {
  ConnectServicesSettingDetails,
  ConnectorManifest,
  ConnectorToolManifest,
  FirstPartyConnectorId,
} from "./types.ts";

export { FIRST_PARTY_CONNECTOR_MANIFESTS } from "./first-party-manifests.ts";

export function getConnectorManifest(id: string): ConnectorManifest | undefined {
  return FIRST_PARTY_CONNECTOR_MANIFESTS.find((manifest) => manifest.id === id);
}

/** Look up a first-party connector tool definition across all built-in manifests. */
export function findFirstPartyConnectorTool(
  toolName: string,
): { readonly manifest: ConnectorManifest; readonly tool: ConnectorToolManifest } | undefined {
  for (const manifest of FIRST_PARTY_CONNECTOR_MANIFESTS) {
    const tool = manifest.tools.find((item) => item.name === toolName);
    if (tool) return { manifest, tool };
  }
  return undefined;
}

/** Select the recommended first-party connectors to prompt during first-run onboarding for a Bot preset. */
export function recommendedConnectorsForPreset(preset: string): readonly FirstPartyConnectorId[] {
  switch (preset) {
    case "issue-to-pr":
      return ["github", "linear"];
    case "sentry-hotfix":
      return ["sentry", "github"];
    case "pr-acceptance":
      return ["github"];
    default:
      return ["github", "linear", "sentry", "slack"];
  }
}

/**
 * Build the `SettingDecisionPayload` shape (matching `@sigo/bots/contract` `settingKind: "connect"`)
 * for first-run onboarding or conversational `"connect services"` prompts (reusable by Stage 5 Routines).
 */
export function buildConnectServicesSettingPayload(input: {
  readonly preset?: string | undefined;
  readonly connectorIds?: readonly FirstPartyConnectorId[] | undefined;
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
      ? "Connect Sentry and GitHub so I can triage alerts and open verified hotfix PRs. Credentials stay encrypted on this computer."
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
