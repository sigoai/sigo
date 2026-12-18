import { committedVectors, fromHex, readVectors, toHex } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  AccountTokenStatus,
  base64ToBytes,
  bytesToBase64,
  decodeNativeToWeb,
  decodeWebToNative,
  encodeNativeToWeb,
  encodeWebToNative,
  SensitiveActionErrorCode,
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
