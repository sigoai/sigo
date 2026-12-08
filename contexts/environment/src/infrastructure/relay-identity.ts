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
