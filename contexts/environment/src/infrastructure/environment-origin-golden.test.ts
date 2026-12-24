import { createHmac } from "node:crypto";

import { committedVectors, readVectors } from "@sigo/golden-vectors/io";
import {
  environmentLinkMessage,
  environmentOriginReportSchema,
  reportedEnvironmentOriginSchema,
  type ReportedEnvironmentOrigin,
} from "@sigo/relay/contract";
import { describe, expect, test } from "vitest";
import { z } from "zod";

// Shared with `crates/sigo-service-client/tests/environment_origin_vectors.rs`.
const VECTORS = "environment/link-origin.json";

/** ADR-0100, written out with Node crypto: the daemon owns the product implementation, in Rust. */
function hostKey(input: {
  platformId: string;
  serviceOrigin: string;
  accountId: string;
  osUserId: string;
}): string {
  const hmac = createHmac("sha256", input.platformId);
  for (const field of ["sigo-host-key.v1", input.serviceOrigin, input.accountId, input.osUserId]) {
    const bytes = Buffer.from(field, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    hmac.update(length).update(bytes);
  }
  return hmac.digest("base64url");
}

function withHostKey(input: Parameters<typeof hostKey>[0] & { name: string }) {
  return { ...input, hostKey: hostKey(input) };
}

const computer = {
  platformId: "00000000-1111-2222-3333-444444444444",
  serviceOrigin: "https://api.sigo.test",
  accountId: "acct-1",
  osUserId: "501",
};
const hostKeys = [
  { name: "a computer", ...computer },
  { name: "another account", ...computer, accountId: "acct-2" },
  { name: "another Service", ...computer, serviceOrigin: "https://sigo.example:8443" },
  { name: "another OS user", ...computer, osUserId: "502" },
  {
    name: "a field boundary moved by one character",
    ...computer,
    accountId: "acct-15",
    osUserId: "01",
  },
].map(withHostKey);

const environmentId = "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10";
const linkMessages = [
  { name: "installed", origin: { kind: "installed", hostKey: hostKey(computer) } },
  {
    name: "development",
    origin: { kind: "development", hostKey: hostKey(computer), label: "feat-sigo-1293" },
  },
  {
    name: "development with a wide-character label",
    origin: { kind: "development", hostKey: hostKey(computer), label: "终端 工作台" },
  },
].map(({ name, origin }) => {
  const parsed = reportedEnvironmentOriginSchema.parse(origin);
  const { serviceOrigin, accountId } = computer;
  return {
    name,
    serviceOrigin,
    accountId,
    environmentId,
    origin: parsed,
    message: environmentLinkMessage(serviceOrigin, accountId, environmentId, parsed),
  };
});

describe("environment origin vectors", () => {
  test("the committed file matches this implementation", () => {
    const generated = { hostKeys, linkMessages };
    expect(committedVectors(VECTORS, generated)).toEqual(generated);
  });

  test("the signed message is v2 and spells out every origin field", () => {
    const key = hostKeys[0]?.hostKey ?? "";
    const { linkMessages: committed } = z
      .object({ linkMessages: z.array(z.object({ message: z.string() })) })
      .parse(readVectors(VECTORS));
    expect(committed[1]?.message).toBe(
      `Sigo environment link v2\0https://api.sigo.test\0acct-1\0${environmentId}\0development\0${key}\0feat-sigo-1293`,
    );
  });

  test("every host key differs", () => {
    expect(new Set(hostKeys.map((entry) => entry.hostKey)).size).toBe(hostKeys.length);
  });
});

describe("a reported origin", () => {
  const key = hostKey(computer);
  const accepts = (origin: unknown) =>
    environmentOriginReportSchema.safeParse({ accountId: "acct-1", origin }).success;

  test("is installed or development, never cloud", () => {
    const installed: ReportedEnvironmentOrigin = { kind: "installed", hostKey: key };
    expect(accepts(installed)).toBe(true);
    expect(accepts({ kind: "development", hostKey: key, label: "main" })).toBe(true);
    expect(accepts({ kind: "cloud" })).toBe(false);
  });

  test("carries exactly the fields of its kind", () => {
    expect(accepts({ kind: "installed" })).toBe(false);
    expect(accepts({ kind: "installed", hostKey: key, label: "main" })).toBe(false);
    expect(accepts({ kind: "development", hostKey: key })).toBe(false);
    expect(accepts({ kind: "installed", hostKey: "short" })).toBe(false);
  });

  test("has a label that is signed as written", () => {
    for (const label of ["", " main", "main\n", "a\0b", "\ud800", "x".repeat(65)])
      expect(accepts({ kind: "development", hostKey: key, label })).toBe(false);
  });
});
