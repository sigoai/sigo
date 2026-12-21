import { accountSessionSchema } from "@sigo/accounts/contract";
import { expect, test } from "vitest";

import { createTestAccount, createTestSession } from "./accounts.ts";
import { startService } from "./service.ts";

test("older Desktop and browser CLI entries only offer recovery on the hosted Service", async () => {
  const service = await startService();
  try {
    for (const [client, heading] of [
      ["desktop", "Update Sigo Desktop"],
      ["cli", "Update the Sigo CLI"],
    ]) {
      for (const path of ["sign-in", "sign-in/github", "handoff"]) {
        const response = await service.fetch(
          `/v1/${client}/${path}?state=cli-12345-${"a".repeat(43)}&code_challenge=${"a".repeat(43)}`,
          { redirect: "manual" },
        );
        expect(response.status).toBe(426);
        expect(response.headers.get("Location")).toBeNull();
        expect(response.headers.get("Set-Cookie")).toBeNull();
        const body = await response.text();
        expect(body).toContain(heading);
        expect(body).not.toMatch(/<form|<script|sh\.sigo\.desktop:|127\.0\.0\.1/);
      }
    }
    for (const path of ["electron/token", "desktop/authorize"]) {
      const response = await service.fetch(`/api/auth/${path}`, { method: "POST" });
      expect(response.status).toBe(404);
    }
  } finally {
    await service.dispose();
  }
});

test("existing desktop, Web, and CLI sessions remain usable with independent sign-out", async () => {
  const service = await startService();
  try {
    const db = await service.d1();
    const { accountId, sessionToken: existingDesktop } = await createTestAccount(db);
    const existingWeb = await createTestSession(db, accountId);
    const existingCli = await createTestSession(db, accountId, undefined, false);
    const session = async (bearer: string) => {
      const response = await service.fetch("/api/auth/get-session", {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      expect(response.status).toBe(200);
      return accountSessionSchema.parse(await response.json());
    };
    const signOut = async (bearer: string) => {
      const response = await service.fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(200);
    };

    for (const token of [existingDesktop, existingWeb, existingCli]) {
      expect((await session(token))?.user.id).toBe(accountId);
    }
    await signOut(existingWeb);
    expect(await session(existingWeb)).toBeNull();
    expect((await session(existingDesktop))?.user.id).toBe(accountId);

    const nextWeb = await createTestSession(db, accountId);
    await signOut(existingDesktop);
    expect(await session(existingDesktop)).toBeNull();
    expect((await session(nextWeb))?.user.id).toBe(accountId);
    expect((await session(existingCli))?.user.id).toBe(accountId);
  } finally {
    await service.dispose();
  }
});
