import type { ModelAccessOverviewResponse } from "@sigo/model-access/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  StyleSheet: { create: (styles: object) => styles },
  Text: "Text",
  View: "View",
}));
vi.mock("../environment-api.ts", () => ({
  createMobileBotTransport: vi.fn(),
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: vi.fn(),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fgMuted: "#999", statusAttention: "#f55" }),
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  FormScrollView: "FormScrollView",
  Input: "Input",
  SettingsGroup: "SettingsGroup",
  SettingsRow: "SettingsRow",
}));

import { ModelsScreen, summarizeModelsOverview } from "./models-screen.tsx";

function baseOverview(
  overrides: Partial<ModelAccessOverviewResponse> = {},
): ModelAccessOverviewResponse {
  return {
    environmentId: "env-1",
    credentials: [],
    detectedClis: [],
    codingPlans: [],
    readiness: { state: "no_model", fix: null, checkedAt: null },
    quotaWindows: [],
    ...overrides,
  };
}

describe("ModelsScreen", () => {
  it("summarizes active model source with credential > coding plan > Sigo free model priority", () => {
    expect(summarizeModelsOverview(undefined)).toBe("Sigo free model");
    expect(summarizeModelsOverview(baseOverview())).toBe("Sigo free model");
    expect(
      summarizeModelsOverview(
        baseOverview({
          codingPlans: [
            {
              codingPlan: "claude-code",
              displayName: "Claude Code",
              readiness: { state: "ready", fix: null, checkedAt: 1000 },
            },
          ],
        }),
      ),
    ).toBe("Claude Code");
    expect(
      summarizeModelsOverview(
        baseOverview({
          credentials: [
            {
              id: "cred-1",
              environmentId: "env-1",
              label: "Anthropic",
              provider: "anthropic",
              mode: "byok_api",
              modelId: "claude-sonnet-4-5",
              keyHint: "sk-ant-•••• 4f2a",
              keyLast4: "4f2a",
              status: "ok",
              checkedAt: 1000,
              verifiedAt: 1000,
              createdAt: 1000,
              updatedAt: 1000,
            },
          ],
        }),
      ),
    ).toBe("Anthropic");
  });

  it("shows an honest offline notice and What runs on what when no computer is online", () => {
    const renderer = createRoot({ textComponentTypes: ["Text", "Callout"] });
    act(() =>
      renderer.render(<ModelsScreen service={new URL("https://sigo.test")} computers={[]} />),
    );

    const notice = renderer.container.queryAll(
      ({ props }) => props.testID === "models-no-computer",
    )[0];
    expect(String(notice?.props.children)).toContain("No computer is online");
    act(() => renderer.unmount());
  });
});
