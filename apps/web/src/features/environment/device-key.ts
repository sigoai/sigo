import type { DeviceKey } from "@sigo/access/contract";

function openDeviceDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("sigo-device", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.addEventListener("error", () => reject(request.error));
  });
}

function readDeviceKey(database: IDBDatabase, scope: string): Promise<CryptoKeyPair | undefined> {
  return new Promise((resolve, reject) => {
    const request = database.transaction("keys").objectStore("keys").get(scope);
    request.onsuccess = () => resolve(request.result);
    request.addEventListener("error", () => reject(request.error));
  });
}

const SCOPE_PREFIX = "device:";

/** Device keys are stored separately per Service and Environment. */
export function deviceKeyScope(serviceOrigin: string, environmentId: string): string {
  return `${SCOPE_PREFIX}${serviceOrigin}:${environmentId}`;
}

export async function loadDeviceKey(scope: string): Promise<CryptoKeyPair | undefined> {
  const database = await openDeviceDatabase();
  try {
    return await readDeviceKey(database, scope);
  } finally {
    database.close();
  }
}

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.addEventListener("abort", () => reject(transaction.error));
  });
}

/** A browser without IndexedDB, or one that blocks it for this site, never had a device key. */
function withoutStorage(error: unknown): boolean {
  return (
    typeof indexedDB === "undefined" ||
    (error instanceof DOMException && ["SecurityError", "InvalidStateError"].includes(error.name))
  );
}

/** Computers of one Service that this browser holds a device key for. */
export async function deviceKeyEnvironments(serviceOrigin: string): Promise<string[]> {
  const database = await openDeviceDatabase().catch((error: unknown) => {
    if (withoutStorage(error)) return undefined;
    throw error;
  });
  if (!database) return [];
  try {
    const transaction = database.transaction("keys");
    const request = transaction.objectStore("keys").getAllKeys();
    await completed(transaction);
    const prefix = deviceKeyScope(serviceOrigin, "");
    return request.result.flatMap((scope) => {
      if (typeof scope !== "string" || !scope.startsWith(prefix)) return [];
      const environmentId = scope.slice(prefix.length);
      // `https://host` is also a prefix of `https://host:8443`.
      return environmentId.includes(":") ? [] : [environmentId];
    });
  } finally {
    database.close();
  }
}

export async function deleteDeviceKeys(
  serviceOrigin: string,
  environmentIds: readonly string[],
): Promise<void> {
  if (environmentIds.length === 0) return;
  const database = await openDeviceDatabase();
  try {
    const transaction = database.transaction("keys", "readwrite");
    const keys = transaction.objectStore("keys");
    for (const environmentId of environmentIds)
      keys.delete(deviceKeyScope(serviceOrigin, environmentId));
    await completed(transaction);
  } finally {
    database.close();
  }
}

export async function getOrCreateDeviceKey(scope: string): Promise<CryptoKeyPair> {
  const database = await openDeviceDatabase();
  try {
    const existing = await readDeviceKey(database, scope);
    if (existing) return existing;

    const generated = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    return await new Promise((resolve, reject) => {
      // Another tab may have finished generating a key in the meantime; pick a single key in a readwrite transaction.
      const transaction = database.transaction("keys", "readwrite");
      const store = transaction.objectStore("keys");
      const request = store.get(scope);
      let key = generated;
      request.onsuccess = () => {
        if (request.result) key = request.result;
        else store.add(generated, scope);
      };
      transaction.oncomplete = () => resolve(key);
      transaction.addEventListener("abort", () => reject(transaction.error));
    });
  } finally {
    database.close();
  }
}

/** JWK coordinates of the device public key (the same key presented in grant commitments). */
export async function devicePublicKey(keys: CryptoKeyPair): Promise<DeviceKey> {
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  if (!jwk.x || !jwk.y) throw new Error("Invalid browser device key.");
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}

export async function channelDeviceSigner(
  keys: CryptoKeyPair,
): Promise<import("@sigo/relay/channel-client").ChannelDeviceSigner> {
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)),
    async sign(bytes) {
      return new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, bytes),
      );
    },
  };
}
