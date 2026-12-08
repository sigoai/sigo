import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalOwnerAuth } from "@sigo/access/server";
import { afterEach, beforeEach, expect, test } from "vitest";

import { DEV_LOCAL_SECRET_FILE, loadOrCreateDevSecret } from "./dev-secret.ts";

let stateDirectory: string;
beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), "sigo-dev-secret-"));
});
afterEach(() => {
  rmSync(stateDirectory, { recursive: true, force: true });
});

test("creates a 0600 secret acceptable to LocalOwnerAuth and reuses it across calls", () => {
  const first = loadOrCreateDevSecret(stateDirectory);
  const second = loadOrCreateDevSecret(stateDirectory);

  expect(second).toBe(first);
  expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // Accepted without throwing by the real LocalOwnerAuth validator.
  const auth = new LocalOwnerAuth(stateDirectory, first);
  expect(auth.credential.secret).toBe(first);

  const file = join(stateDirectory, DEV_LOCAL_SECRET_FILE);
  expect(readFileSync(file, "utf8").trim()).toBe(first);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

test("regenerates and overwrites the secret when the persisted file is corrupt", () => {
  const file = join(stateDirectory, DEV_LOCAL_SECRET_FILE);
  writeFileSync(file, "not-a-valid-secret\n", { mode: 0o644 });

  const recovered = loadOrCreateDevSecret(stateDirectory);

  expect(recovered).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(readFileSync(file, "utf8").trim()).toBe(recovered);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});
