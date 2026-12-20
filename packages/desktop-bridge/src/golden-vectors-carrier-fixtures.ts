import { SensitiveActionErrorCode, type NativeToWebInit, type WebToNativeInit } from "./index.ts";

export interface CarrierVectorFixtures {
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

export const CARRIER_VECTOR_FIXTURES: CarrierVectorFixtures = {
  webToNative: [
    {
      name: "carrier_open_stream",
      init: {
        requestId: "",
        payload: {
          case: "carrierOpenStream",
          value: {
            streamId: 1,
            environmentId: "env-local-1",
            priority: 0,
            compressible: false,
            openHeader: new Uint8Array([0x0a, 0x1d, 0x2f, 0x73, 0x69, 0x67, 0x6f]),
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierOpenStream",
        streamId: 1,
        environmentId: "env-local-1",
        priority: 0,
        compressible: false,
        openHeaderHex: "0a1d2f7369676f",
      },
    },
    {
      name: "carrier_stream_frame",
      init: {
        requestId: "",
        payload: {
          case: "carrierStreamFrame",
          value: {
            streamId: 1,
            data: new Uint8Array([0x08, 0x01, 0x12, 0x02, 0x6f, 0x6b]),
            endStream: true,
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierStreamFrame",
        streamId: 1,
        dataHex: "080112026f6b",
        endStream: true,
      },
    },
    {
      name: "carrier_close_stream",
      init: {
        requestId: "",
        payload: {
          case: "carrierCloseStream",
          value: { streamId: 1 },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierCloseStream",
        streamId: 1,
      },
    },
    {
      name: "carrier_reset_stream",
      init: {
        requestId: "",
        payload: {
          case: "carrierResetStream",
          value: { streamId: 1, reason: "aborted" },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierResetStream",
        streamId: 1,
        reason: "aborted",
      },
    },
    {
      name: "owner_access_list_devices",
      init: {
        requestId: "req-oa-1",
        payload: {
          case: "ownerAccessAction",
          value: {
            environmentId: "env-local-1",
            action: { case: "listOwnerDevices", value: {} },
          },
        },
      },
      expected: {
        requestId: "req-oa-1",
        payloadCase: "ownerAccessAction",
        environmentId: "env-local-1",
        actionCase: "listOwnerDevices",
      },
    },
    {
      name: "owner_access_approve_device",
      init: {
        requestId: "req-oa-2",
        payload: {
          case: "ownerAccessAction",
          value: {
            environmentId: "env-local-1",
            action: {
              case: "approveOwnerDevice",
              value: {
                deviceId: "dev-ipad-1",
                expectedCode: "ABCD-EFGH",
                hasExpectedApproval: true,
                expectedExpiresAtMs: 1_797_654_999_000n,
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-oa-2",
        payloadCase: "ownerAccessAction",
        environmentId: "env-local-1",
        actionCase: "approveOwnerDevice",
        deviceId: "dev-ipad-1",
        expectedCode: "ABCD-EFGH",
        hasExpectedApproval: true,
        expectedExpiresAtMs: 1_797_654_999_000,
      },
    },
    {
      name: "owner_access_set_policy",
      init: {
        requestId: "req-oa-3",
        payload: {
          case: "ownerAccessAction",
          value: {
            environmentId: "env-local-1",
            action: { case: "setOwnerPolicy", value: { policy: "approve" } },
          },
        },
      },
      expected: {
        requestId: "req-oa-3",
        payloadCase: "ownerAccessAction",
        environmentId: "env-local-1",
        actionCase: "setOwnerPolicy",
        policy: "approve",
      },
    },
  ],
  nativeToWeb: [
    {
      name: "carrier_stream_opened",
      init: {
        requestId: "",
        payload: {
          case: "carrierStreamOpened",
          value: { streamId: 1 },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierStreamOpened",
        streamId: 1,
      },
    },
    {
      name: "carrier_stream_data",
      init: {
        requestId: "",
        payload: {
          case: "carrierStreamData",
          value: {
            streamId: 1,
            data: new Uint8Array([0x00, 0x0a, 0x03, 0x62, 0x6f, 0x74]),
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierStreamData",
        streamId: 1,
        dataHex: "000a03626f74",
      },
    },
    {
      name: "carrier_stream_closed",
      init: {
        requestId: "",
        payload: {
          case: "carrierStreamClosed",
          value: { streamId: 1 },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierStreamClosed",
        streamId: 1,
      },
    },
    {
      name: "carrier_stream_reset_denied",
      init: {
        requestId: "",
        payload: {
          case: "carrierStreamReset",
          value: {
            streamId: 2,
            statusCode: 7,
            domainCode: "carrier_service_denied",
            message:
              "RPC service `sigo.terminals.v1.TerminalService` is denied on the Web surface carrier.",
          },
        },
      },
      expected: {
        requestId: "",
        payloadCase: "carrierStreamReset",
        streamId: 2,
        statusCode: 7,
        domainCode: "carrier_service_denied",
        message:
          "RPC service `sigo.terminals.v1.TerminalService` is denied on the Web surface carrier.",
      },
    },
    {
      name: "owner_access_response_payload",
      init: {
        requestId: "req-oa-1",
        payload: {
          case: "ownerAccessAction",
          value: {
            outcome: {
              case: "payloadJson",
              value: new TextEncoder().encode(
                '{"policy":"trust","approvals":[],"devices":[],"revoked":[]}',
              ),
            },
          },
        },
      },
      expected: {
        requestId: "req-oa-1",
        payloadCase: "ownerAccessAction",
        outcomeCase: "payloadJson",
        payloadText: '{"policy":"trust","approvals":[],"devices":[],"revoked":[]}',
      },
    },
    {
      name: "owner_access_response_cancelled",
      init: {
        requestId: "req-oa-2",
        payload: {
          case: "ownerAccessAction",
          value: {
            outcome: {
              case: "error",
              value: {
                code: SensitiveActionErrorCode.CANCELLED,
                message: "Action cancelled by user.",
                httpStatus: 0,
              },
            },
          },
        },
      },
      expected: {
        requestId: "req-oa-2",
        payloadCase: "ownerAccessAction",
        outcomeCase: "error",
        code: SensitiveActionErrorCode.CANCELLED,
        message: "Action cancelled by user.",
        httpStatus: 0,
      },
    },
  ],
};
