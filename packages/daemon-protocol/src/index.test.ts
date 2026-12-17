import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import * as generated from "./gen/index.ts";
import * as entry from "./index.ts";

describe("package entrypoint", () => {
  it("re-exports every generated schema, enum, and service", () => {
    const exported = new Map<string, unknown>(Object.entries(entry));
    const missing = Object.entries(generated)
      .filter(([name, value]) => exported.get(name) !== value)
      .map(([name]) => name);

    expect(missing).toEqual([]);
  });

  it("exposes enums declared inside messages", () => {
    expect(entry).toMatchObject({
      DecidePublicationConsentRequest_Choice: {
        UNSPECIFIED: 0,
        KEEP_ON_SIGO: 1,
        KEEP_ON_COMPUTER: 2,
      },
      SubmitPublicationResponse_Outcome: {
        UNSPECIFIED: 0,
        WAITING_FOR_OWNER: 1,
        QUEUED: 2,
        PUBLISHED: 3,
      },
    });
  });

  it("keeps the codec, framing, error, and RPC runtime exports", () => {
    expect(entry).toMatchObject({
      createProto: expect.any(Function),
      decodeProto: expect.any(Function),
      encodeProto: expect.any(Function),
      encodeOpenHeader: expect.any(Function),
      decodeResponseFrame: expect.any(Function),
      DaemonRpcError: expect.any(Function),
      createDaemonRpcClient: expect.any(Function),
      createDaemonRpcServer: expect.any(Function),
      HASH_MISMATCH_DOMAIN_CODE: "hash_mismatch",
      SLUG_CONFLICT_DOMAIN_CODE: "slug_conflict",
      TASK_NOT_FOUND_DOMAIN_CODE: "task_not_found",
    });
  });

  it("excludes internal Runtime proto definitions from TypeScript codegen", () => {
    const genDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "gen");
    expect(existsSync(path.join(genDir, "sigo/runtime"))).toBe(false);
    expect("RuntimeInternalService" in generated).toBe(false);
    expect("RuntimeInternalService" in entry).toBe(false);
  });
});
