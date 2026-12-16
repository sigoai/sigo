import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";

import { createProto, decodeProto, encodeProto } from "./codec.ts";
import {
  DaemonDescriptorSchema,
  DegradedCapabilityCode,
  HelloRequestSchema,
  HelloResponseSchema,
  OpenHeaderSchema,
  StatusCode,
  TrailerSchema,
} from "./gen/index.ts";
import {
  DaemonDescriptorSchema as RawDaemonDescriptorSchema,
  HelloResponseSchema as RawHelloResponseSchema,
} from "./gen/sigo/environment/v1/hello_pb.ts";

describe("proto codec (JS_NUMBER 64-bit mapping)", () => {
  it("encodes and decodes HelloResponse with JS_NUMBER 64-bit fields as number without BigInt", () => {
    const startedAtMs = 1_790_123_456_789;
    const pid = 42_195;

    const bytes = encodeProto(HelloResponseSchema, {
      protocolVersion: 1,
      appVersion: "1.4.2",
      features: ["owner-device-command", "host-daemon-diagnostics"],
      daemon: {
        environmentId: "env-123",
        appVersion: "1.4.2",
        protocolVersions: [1, 2],
        features: ["owner-device-command"],
        pid,
        startedAtMs,
        host: "cli",
      },
      degraded: [
        {
          module: "relay",
          code: DegradedCapabilityCode.RELAY_DISCONNECTED,
          message: "Relay offline",
          recoveryAction: "Check network connectivity",
        },
      ],
    });

    // Wire bytes must match standard protobuf-es encoding byte-for-byte.
    const rawExpected = toBinary(
      RawHelloResponseSchema,
      create(RawHelloResponseSchema, {
        protocolVersion: 1,
        appVersion: "1.4.2",
        features: ["owner-device-command", "host-daemon-diagnostics"],
        daemon: create(RawDaemonDescriptorSchema, {
          environmentId: "env-123",
          appVersion: "1.4.2",
          protocolVersions: [1, 2],
          features: ["owner-device-command"],
          pid: BigInt(pid),
          startedAtMs: BigInt(startedAtMs),
          host: "cli",
        }),
        degraded: [
          {
            module: "relay",
            code: DegradedCapabilityCode.RELAY_DISCONNECTED,
            message: "Relay offline",
            recoveryAction: "Check network connectivity",
          },
        ],
      }),
    );
    expect(bytes).toEqual(rawExpected);

    // Decoding produces JS `number` values (not BigInt) for JS_NUMBER 64-bit fields.
    const decoded = decodeProto(HelloResponseSchema, bytes);
    expect(decoded.protocolVersion).toBe(1);
    expect(decoded.appVersion).toBe("1.4.2");
    expect(decoded.features).toEqual(["owner-device-command", "host-daemon-diagnostics"]);
    expect(typeof decoded.daemon?.pid).toBe("number");
    expect(decoded.daemon?.pid).toBe(pid);
    expect(typeof decoded.daemon?.startedAtMs).toBe("number");
    expect(decoded.daemon?.startedAtMs).toBe(startedAtMs);
    expect(decoded.degraded).toHaveLength(1);
    expect(decoded.degraded[0]?.code).toBe(DegradedCapabilityCode.RELAY_DISCONNECTED);

    // Cross-check standard protobuf-es decoder reads the exact same wire bytes.
    const rawDecoded = fromBinary(RawHelloResponseSchema, bytes);
    expect(rawDecoded.daemon?.pid).toBe(BigInt(pid));
    expect(rawDecoded.daemon?.startedAtMs).toBe(BigInt(startedAtMs));
  });

  it("handles negative int64 and MAX_SAFE_INTEGER accurately for JS_NUMBER fields", () => {
    for (const startedAtMs of [
      0,
      -1,
      -1_700_000_000_000,
      Number.MAX_SAFE_INTEGER,
      -Number.MAX_SAFE_INTEGER,
    ]) {
      const bytes = encodeProto(DaemonDescriptorSchema, {
        pid: Number.MAX_SAFE_INTEGER,
        startedAtMs,
      });
      const decoded = decodeProto(DaemonDescriptorSchema, bytes);
      expect(typeof decoded.startedAtMs).toBe("number");
      expect(decoded.startedAtMs).toBe(startedAtMs);
      expect(decoded.pid).toBe(Number.MAX_SAFE_INTEGER);

      const raw = fromBinary(RawDaemonDescriptorSchema, bytes);
      expect(raw.startedAtMs).toBe(BigInt(startedAtMs));
      expect(raw.pid).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    }
  });

  it("rejects out-of-safe-range 64-bit values on decode and encode instead of silently truncating", () => {
    const huge = BigInt(Number.MAX_SAFE_INTEGER) + 100n;
    const rawBytes = toBinary(
      RawDaemonDescriptorSchema,
      create(RawDaemonDescriptorSchema, { pid: huge }),
    );
    expect(() => decodeProto(DaemonDescriptorSchema, rawBytes)).toThrow(RangeError);
    expect(() => encodeProto(DaemonDescriptorSchema, { pid: Number.MAX_SAFE_INTEGER + 2 })).toThrow(
      RangeError,
    );
  });

  it("round-trips OpenHeader, Trailer maps, and HelloRequest defaults cleanly", () => {
    const headerBytes = encodeProto(OpenHeaderSchema, {
      method: "/sigo.environment.v1.EnvironmentService/Hello",
      deadlineMs: 10_000,
      traceId: "trace-abc",
    });
    const header = decodeProto(OpenHeaderSchema, headerBytes);
    expect(header.method).toBe("/sigo.environment.v1.EnvironmentService/Hello");
    expect(typeof header.deadlineMs).toBe("number");
    expect(header.deadlineMs).toBe(10_000);
    expect(header.traceId).toBe("trace-abc");

    const trailerBytes = encodeProto(TrailerSchema, {
      status: StatusCode.FAILED_PRECONDITION,
      domainCode: "update_client",
      message: "Client too old",
      details: { daemon_version: "2.3.0" },
    });
    const trailer = decodeProto(TrailerSchema, trailerBytes);
    expect(trailer.status).toBe(StatusCode.FAILED_PRECONDITION);
    expect(trailer.domainCode).toBe("update_client");
    expect(trailer.details).toEqual({ daemon_version: "2.3.0" });

    const req = createProto(HelloRequestSchema, { protocolVersions: [1], appVersion: "1.0.0" });
    expect(req.features).toEqual([]);
  });

  it("never invokes BigInt during JS_NUMBER encode or decode (Hermes allocation guard)", () => {
    const originalBigInt = globalThis.BigInt;
    let calls = 0;
    const guard = ((...args: Parameters<typeof BigInt>) => {
      calls++;
      return originalBigInt(...args);
    }) as typeof BigInt;
    globalThis.BigInt = guard;
    try {
      const bytes = encodeProto(HelloResponseSchema, {
        protocolVersion: 1,
        appVersion: "1.0.0",
        features: [],
        daemon: {
          environmentId: "env-1",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: [],
          pid: 99_999,
          startedAtMs: 1_790_123_456_789,
          host: "cli",
        },
        degraded: [],
      });
      const decoded = decodeProto(HelloResponseSchema, bytes);
      expect(decoded.daemon?.pid).toBe(99_999);
      expect(decoded.daemon?.startedAtMs).toBe(1_790_123_456_789);
      expect(calls).toBe(0);
    } finally {
      globalThis.BigInt = originalBigInt;
    }
  });
});
