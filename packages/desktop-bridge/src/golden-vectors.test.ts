import { committedVectors, fromHex, readVectors, toHex } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { CARRIER_VECTOR_FIXTURES } from "./golden-vectors-carrier-fixtures.ts";
import {
  AccountTokenStatus,
  base64ToBytes,
  bytesToBase64,
  decodeNativeToWeb,
  decodeWebToNative,
  DensityPreference,
  encodeNativeToWeb,
  encodeWebToNative,
  PaletteSearchItemKind,
  RightPanelState,
  SensitiveActionErrorCode,
  ThemePreference,
  type NativeToWebInit,
  type WebToNativeInit,
} from "./index.ts";

const VECTORS_NAME = "desktop-bridge/envelopes.json";

const hexSchema = z.string().regex(/^(?:[0-9a-f]{2})*$/);
const vectorFileSchema = z.object({
  webToNative: z.array(
    z.object({
      name: z.string(),
      wireHex: hexSchema,
      wireBase64: z.string(),
      expected: z.record(z.string(), z.unknown()),
    }),
  ),
  nativeToWeb: z.array(
    z.object({
      name: z.string(),
      wireHex: hexSchema,
      wireBase64: z.string(),
      expected: z.record(z.string(), z.unknown()),
    }),
  ),
});

interface VectorFixture {
  readonly webToNative: ReadonlyArray<{
    readonly name: string;
    readonly init: WebToNativeInit;
    readonly expected: Record<string, unknown>;
  }>;
  readonly nativeToWeb: ReadonlyArray<{
    readonly name: string;
    readonly init: NativeToWebInit;
    readonly expected: Record<string, unknown>;
  }>;
}

const FIXTURES: VectorFixture = {
  webToNative: [
    {
      name: "request_account_token_initial",
      init: {
        requestId: "req-1",
        payload: {
          case: "requestAccountToken",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            forceRefresh: false,
          },
        },
      },
      expected: {
        requestId: "req-1",
        payloadCase: "requestAccountToken",
        serviceOrigin: "https://api.sigo.sh",
        forceRefresh: false,
      },
    },
    {
      name: "request_account_token_force_refresh",
      init: {
        requestId: "req-2",
        payload: {
          case: "requestAccountToken",
          value: {
            serviceOrigin: "http://127.0.0.1:18787",
            forceRefresh: true,
          },
        },
      },
      expected: {
        requestId: "req-2",
        payloadCase: "requestAccountToken",
        serviceOrigin: "http://127.0.0.1:18787",
        forceRefresh: true,
      },
    },
    {
      name: "request_native_sign_in",
      init: {
        requestId: "",
        payload: {
          case: "requestNativeSignIn",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            reason: "unauthenticated",
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "requestNativeSignIn",
        serviceOrigin: "https://api.sigo.sh",
        reason: "unauthenticated",
      },
    },
    {
      name: "request_sign_out",
      init: {
        requestId: "",
        payload: {
          case: "requestSignOut",
          value: {
            serviceOrigin: "https://api.sigo.sh",
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "requestSignOut",
        serviceOrigin: "https://api.sigo.sh",
      },
    },
    {
      name: "create_personal_access_token_with_expiry",
      init: {
        requestId: "req-3",
        payload: {
          case: "sensitiveAccountAction",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            action: {
              case: "createPersonalAccessToken",
              value: {
                name: "CI Deploy",
                expiresInDays: 90,
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-3",
        payloadCase: "sensitiveAccountAction",
        serviceOrigin: "https://api.sigo.sh",
        actionCase: "createPersonalAccessToken",
        name: "CI Deploy",
        expiresInDays: 90,
      },
    },
    {
      name: "create_personal_access_token_no_expiry",
      init: {
        requestId: "req-4",
        payload: {
          case: "sensitiveAccountAction",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            action: {
              case: "createPersonalAccessToken",
              value: {
                name: "Forever CLI",
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-4",
        payloadCase: "sensitiveAccountAction",
        serviceOrigin: "https://api.sigo.sh",
        actionCase: "createPersonalAccessToken",
        name: "Forever CLI",
        expiresInDays: null,
      },
    },
    {
      name: "approve_device_code_intent",
      init: {
        requestId: "req-5",
        payload: {
          case: "sensitiveAccountAction",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            action: {
              case: "approveDeviceCode",
              value: {
                userCode: "ABCD-EFGH",
                approve: true,
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-5",
        payloadCase: "sensitiveAccountAction",
        serviceOrigin: "https://api.sigo.sh",
        actionCase: "approveDeviceCode",
        userCode: "ABCD-EFGH",
        approve: true,
      },
    },
    {
      name: "delete_account_intent",
      init: {
        requestId: "req-6",
        payload: {
          case: "sensitiveAccountAction",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            action: {
              case: "deleteAccount",
              value: {},
            },
          },
        },
      },
      expected: {
        requestId: "req-6",
        payloadCase: "sensitiveAccountAction",
        serviceOrigin: "https://api.sigo.sh",
        actionCase: "deleteAccount",
      },
    },
    {
      name: "open_live_preview_intent",
      init: {
        requestId: "",
        payload: {
          case: "openLivePreview",
          value: {
            environmentId: "env-remote-1",
            botId: "bot-7",
            attemptId: "attempt-41",
            title: "Safari pay click",
            wake: true,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "openLivePreview",
        environmentId: "env-remote-1",
        botId: "bot-7",
        attemptId: "attempt-41",
        title: "Safari pay click",
        wake: true,
      },
    },
    {
      name: "open_terminal_pane_intent",
      init: {
        requestId: "",
        payload: {
          case: "openTerminalPane",
          value: {
            environmentId: "env-local-1",
            terminalId: "term-42",
            coreId: "core-a",
            peek: true,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "openTerminalPane",
        environmentId: "env-local-1",
        terminalId: "term-42",
        coreId: "core-a",
        peek: true,
      },
    },
    {
      name: "report_web_route",
      init: {
        requestId: "",
        payload: {
          case: "reportWebRoute",
          value: {
            tabId: "web-tab-1",
            route: "/?workspaces=ws-1&tab=projects",
            title: "Projects",
            peek: false,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "reportWebRoute",
        tabId: "web-tab-1",
        route: "/?workspaces=ws-1&tab=projects",
        title: "Projects",
        peek: false,
      },
    },
    {
      name: "report_right_panel_none",
      init: {
        requestId: "",
        payload: {
          case: "reportRightPanel",
          value: { tabId: "web-tab-1", state: RightPanelState.NONE },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "reportRightPanel",
        tabId: "web-tab-1",
        state: 1,
      },
    },
    {
      name: "report_right_panel_bot_home_open",
      init: {
        requestId: "",
        payload: {
          case: "reportRightPanel",
          value: { tabId: "bot:env-1:bot-7", state: RightPanelState.BOT_HOME_OPEN },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "reportRightPanel",
        tabId: "bot:env-1:bot-7",
        state: 3,
      },
    },
    {
      name: "update_preferences_intent",
      init: {
        requestId: "",
        payload: {
          case: "updatePreferences",
          value: {
            theme: ThemePreference.LIGHT,
            density: DensityPreference.COMPACT,
            reducedMotion: true,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "updatePreferences",
        theme: ThemePreference.LIGHT,
        density: DensityPreference.COMPACT,
        reducedMotion: true,
      },
    },
    {
      name: "update_shortcuts_intent",
      init: {
        requestId: "",
        payload: {
          case: "updateShortcuts",
          value: {
            preferencesJson: '{"version":3,"host":"desktop","platform":"macos","bindings":[]}',
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "updateShortcuts",
        preferencesJson: '{"version":3,"host":"desktop","platform":"macos","bindings":[]}',
      },
    },
    {
      name: "web_surface_ready",
      init: {
        requestId: "",
        payload: {
          case: "webSurfaceReady",
          value: {
            route: "/?workspaces=ws-1",
            mountedTabs: 2,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "webSurfaceReady",
        route: "/?workspaces=ws-1",
        mountedTabs: 2,
      },
    },
    {
      name: "palette_search_response_project",
      init: {
        requestId: "palette-search-1",
        payload: {
          case: "paletteSearchResponse",
          value: {
            query: "signal",
            items: [
              {
                kind: PaletteSearchItemKind.PROJECT,
                id: "project-1",
                title: "Signal routing",
                subtitle: "Payments",
                route: "/?workspaces=ws-1&project=signal-routing-0123456789ab",
                workspaceId: "ws-1",
                workspaceName: "Payments",
              },
            ],
          },
        },
      },
      expected: {
        requestId: "palette-search-1",
        payloadCase: "paletteSearchResponse",
        query: "signal",
        itemKind: "PALETTE_SEARCH_ITEM_KIND_PROJECT",
        itemId: "project-1",
        itemRoute: "/?workspaces=ws-1&project=signal-routing-0123456789ab",
      },
    },
    ...CARRIER_VECTOR_FIXTURES.webToNative,
  ],
  nativeToWeb: [
    {
      name: "account_token_authenticated",
      init: {
        requestId: "req-1",
        payload: {
          case: "accountToken",
          value: {
            status: AccountTokenStatus.AUTHENTICATED,
            serviceOrigin: "https://api.sigo.sh",
            token: "header.payload.signature",
            expiresAtMs: 1_797_654_900_000n,
            accountId: "acct-0194f0",
          },
        },
      },
      expected: {
        requestId: "req-1",
        payloadCase: "accountToken",
        status: AccountTokenStatus.AUTHENTICATED,
        serviceOrigin: "https://api.sigo.sh",
        token: "header.payload.signature",
        expiresAtMs: 1_797_654_900_000,
        accountId: "acct-0194f0",
      },
    },
    {
      name: "account_token_signed_out",
      init: {
        requestId: "req-2",
        payload: {
          case: "accountToken",
          value: {
            status: AccountTokenStatus.SIGNED_OUT,
            serviceOrigin: "https://api.sigo.sh",
            token: "",
            expiresAtMs: 0n,
            accountId: "",
          },
        },
      },
      expected: {
        requestId: "req-2",
        payloadCase: "accountToken",
        status: AccountTokenStatus.SIGNED_OUT,
        serviceOrigin: "https://api.sigo.sh",
        token: "",
        expiresAtMs: 0,
        accountId: "",
      },
    },
    {
      name: "session_cleared_push",
      init: {
        requestId: "",
        payload: {
          case: "sessionCleared",
          value: {
            serviceOrigin: "https://api.sigo.sh",
            reason: "user_sign_out",
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "sessionCleared",
        serviceOrigin: "https://api.sigo.sh",
        reason: "user_sign_out",
      },
    },
    {
      name: "created_personal_access_token_result",
      init: {
        requestId: "req-3",
        payload: {
          case: "sensitiveAccountAction",
          value: {
            outcome: {
              case: "createdPersonalAccessToken",
              value: {
                id: "pat-1",
                name: "CI Deploy",
                displayPrefix: "sigo_pat_AbCd",
                expiresAtMs: 1_805_430_000_000n,
                createdAtMs: 1_797_654_000_000n,
                token: "sigo_pat_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-3",
        payloadCase: "sensitiveAccountAction",
        outcomeCase: "createdPersonalAccessToken",
        id: "pat-1",
        name: "CI Deploy",
        displayPrefix: "sigo_pat_AbCd",
        expiresAtMs: 1_805_430_000_000,
        createdAtMs: 1_797_654_000_000,
        token: "sigo_pat_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
      },
    },
    {
      name: "sensitive_action_cancelled_error",
      init: {
        requestId: "req-4",
        payload: {
          case: "sensitiveAccountAction",
          value: {
            outcome: {
              case: "error",
              value: {
                code: SensitiveActionErrorCode.CANCELLED,
                message: "User cancelled native confirmation.",
                httpStatus: 0,
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-4",
        payloadCase: "sensitiveAccountAction",
        outcomeCase: "error",
        code: SensitiveActionErrorCode.CANCELLED,
        message: "User cancelled native confirmation.",
        httpStatus: 0,
      },
    },
    {
      name: "bridge_error",
      init: {
        requestId: "req-9",
        payload: {
          case: "error",
          value: {
            code: "untrusted_origin",
            message: "Origin rejected.",
          },
        },
      },
      expected: {
        requestId: "req-9",
        payloadCase: "error",
        code: "untrusted_origin",
        message: "Origin rejected.",
      },
    },
    {
      name: "navigate_web_surface",
      init: {
        requestId: "",
        payload: {
          case: "navigateWebSurface",
          value: {
            tabId: "web-tab-1",
            route: "/?workspaces=ws-1&taskLabel=lbl-urgent",
            activate: true,
            peek: false,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "navigateWebSurface",
        tabId: "web-tab-1",
        route: "/?workspaces=ws-1&taskLabel=lbl-urgent",
        activate: true,
        peek: false,
      },
    },
    {
      name: "close_web_tab",
      init: {
        requestId: "",
        payload: {
          case: "closeWebTab",
          value: {
            tabId: "web-tab-1",
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "closeWebTab",
        tabId: "web-tab-1",
      },
    },
    {
      name: "sync_preferences",
      init: {
        requestId: "",
        payload: {
          case: "syncPreferences",
          value: {
            theme: ThemePreference.LIGHT,
            density: DensityPreference.COMPACT,
            reducedMotion: true,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "syncPreferences",
        theme: ThemePreference.LIGHT,
        density: DensityPreference.COMPACT,
        reducedMotion: true,
      },
    },
    {
      name: "sync_shortcuts",
      init: {
        requestId: "",
        payload: {
          case: "syncShortcuts",
          value: {
            preferencesJson: '{"version":3,"host":"desktop","platform":"macos","bindings":[]}',
            globalKeystrokes: ["cmd+k", "cmd+w", "cmd+1"],
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "syncShortcuts",
        preferencesJson: '{"version":3,"host":"desktop","platform":"macos","bindings":[]}',
        globalKeystrokes: ["cmd+k", "cmd+w", "cmd+1"],
      },
    },
    {
      name: "focus_web_surface",
      init: {
        requestId: "",
        payload: {
          case: "focusWebSurface",
          value: {
            tabId: "web-tab-1",
            restoreCaret: true,
            generation: 9n,
            route: "/?workspaces=ws-1",
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "focusWebSurface",
        tabId: "web-tab-1",
        restoreCaret: true,
        generation: 9,
        route: "/?workspaces=ws-1",
      },
    },
    {
      name: "web_focus_state",
      init: {
        requestId: "",
        payload: {
          case: "webFocusState",
          value: {
            pageFocused: false,
            generation: 8n,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "webFocusState",
        pageFocused: false,
        generation: 8,
      },
    },
    {
      name: "toggle_right_panel",
      init: {
        requestId: "",
        payload: { case: "toggleRightPanel", value: { tabId: "bot:env-1:bot-7" } },
      },
      expected: {
        requestId: "",
        payloadCase: "toggleRightPanel",
        tabId: "bot:env-1:bot-7",
      },
    },
    {
      name: "connector_sign_in_returned",
      init: {
        requestId: "",
        payload: { case: "connectorSignInReturned", value: { answer: "code=c-1&state=s-1" } },
      },
      expected: {
        requestId: "",
        payloadCase: "connectorSignInReturned",
        answer: "code=c-1&state=s-1",
      },
    },
    {
      name: "send_kept_messages",
      init: { requestId: "", payload: { case: "sendKeptMessages", value: {} } },
      expected: { requestId: "", payloadCase: "sendKeptMessages" },
    },
    ...CARRIER_VECTOR_FIXTURES.nativeToWeb,
  ],
};

function buildVectors() {
  return {
    webToNative: FIXTURES.webToNative.map(({ name, init, expected }) => {
      const bytes = encodeWebToNative(init);
      return {
        name,
        wireHex: toHex(bytes),
        wireBase64: bytesToBase64(bytes),
        expected,
      };
    }),
    nativeToWeb: FIXTURES.nativeToWeb.map(({ name, init, expected }) => {
      const bytes = encodeNativeToWeb(init);
      return {
        name,
        wireHex: toHex(bytes),
        wireBase64: bytesToBase64(bytes),
        expected,
      };
    }),
  };
}

describe("sigo.desktop_bridge.v1 golden vectors", () => {
  test("committed golden vector file matches TypeScript protobuf wire bytes", () => {
    const generated = buildVectors();
    expect(committedVectors(VECTORS_NAME, generated)).toEqual(generated);
  });

  test("round-trips every committed WebToNative and NativeToWeb vector", () => {
    const file = vectorFileSchema.parse(readVectors(VECTORS_NAME));
    for (const vector of file.webToNative) {
      const fromHexBytes = fromHex(vector.wireHex);
      const fromB64Bytes = base64ToBytes(vector.wireBase64);
      expect(toHex(fromB64Bytes)).toBe(vector.wireHex);
      const decoded = decodeWebToNative(fromHexBytes);
      expect(decoded.requestId).toBe(vector.expected.requestId);
      expect(decoded.payload.case).toBe(vector.expected.payloadCase);
      expect(toHex(encodeWebToNative(decoded))).toBe(vector.wireHex);
    }
    for (const vector of file.nativeToWeb) {
      const fromHexBytes = fromHex(vector.wireHex);
      const fromB64Bytes = base64ToBytes(vector.wireBase64);
      expect(toHex(fromB64Bytes)).toBe(vector.wireHex);
      const decoded = decodeNativeToWeb(fromHexBytes);
      expect(decoded.requestId).toBe(vector.expected.requestId);
      expect(decoded.payload.case).toBe(vector.expected.payloadCase);
      expect(toHex(encodeNativeToWeb(decoded))).toBe(vector.wireHex);
    }
  });
});
