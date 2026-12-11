import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { encodeEnvironmentKey } from "@sigo/relay-tunnel";

const algorithm = { name: "ECDSA", namedCurve: "P-256" };

export async function loadRelayIdentity(directory: string): Promise<{
  publicKey: string;
  signingKey: CryptoKey;
}> {
  const generated = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  const privateKey = await crypto.subtle.exportKey("pkcs8", generated.privateKey);
  const publicKey = await crypto.subtle.exportKey("raw", generated.publicKey);
  const database = new DatabaseSync(join(directory, "environment.sqlite"));
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS relay_identity (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        secret BLOB NOT NULL, public TEXT NOT NULL
      );
    `);
    const key = database.prepare("SELECT secret, public FROM relay_identity WHERE singleton = 1");
    if (!key.get()) {
      database
        .prepare("INSERT OR IGNORE INTO relay_identity VALUES (1, ?, ?)")
        .run(new Uint8Array(privateKey), encodeEnvironmentKey(publicKey));
    }
    const entry = key.get();
    if (!(entry?.secret instanceof Uint8Array) || typeof entry.public !== "string")
      throw new Error("Relay identity unavailable.");
    return {
      publicKey: entry.public,
      signingKey: await crypto.subtle.importKey(
        "pkcs8",
        Uint8Array.from(entry.secret),
        algorithm,
        false,
        ["sign"],
      ),
    };
  } finally {
    database.close();
  }
}

/** Confirm the existing Environment key pair before trusting pre-upgrade devices. */
export async function validateStoredRelayIdentity(
  directory: string,
  required: boolean,
): Promise<string | undefined> {
  const path = join(directory, "environment.sqlite");
  using database = existsSync(path) ? new DatabaseSync(path, { readOnly: true }) : undefined;
  const entry =
    database
      ?.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'relay_identity'")
      .get() &&
    database.prepare("SELECT secret, public FROM relay_identity WHERE singleton = 1").get();
  if (!entry && !required) return;
  const unavailable = "The existing Environment identity could not be validated.";
  if (!(entry?.secret instanceof Uint8Array) || typeof entry.public !== "string")
    throw new Error(unavailable);
  const id = database?.prepare("SELECT id FROM environment WHERE singleton = 1").get()?.id;
  if (typeof id !== "string" || id.length === 0) throw new Error(unavailable);
  try {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      Uint8Array.from(entry.secret),
      algorithm,
      false,
      ["sign"],
    );
    const publicKey = await crypto.subtle.importKey(
      "raw",
      Buffer.from(entry.public, "base64url"),
      algorithm,
      false,
      ["verify"],
    );
    const data = new Uint8Array([0]);
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      data,
    );
    if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, data))
      return id;
  } catch {
    // Keep stored identity material out of diagnostics.
  }
  throw new Error(unavailable);
}
