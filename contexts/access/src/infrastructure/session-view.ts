import { watch } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { openSqliteReader } from "@sigo/sqlite-store";

import { ACCESS_DATABASE_FILE, digest } from "./access-database.ts";

export interface AccessSessionViewRow {
  deviceId: string;
  name: string | null;
  expiresAt: number;
}

/** Stable supervisor read path. This connection never migrates or opens any attached database. */
export class AccessSessionView {
  readonly #directory: string;
  #database: DatabaseSync | undefined;

  constructor(directory: string) {
    this.#directory = directory;
  }

  #open(): DatabaseSync {
    if (!this.#database) {
      this.#database = openSqliteReader(join(this.#directory, ACCESS_DATABASE_FILE));
      this.#database.exec("PRAGMA busy_timeout = 20");
    }
    return this.#database;
  }

  session(token: string): AccessSessionViewRow | undefined {
    const row = this.#open()
      .prepare(
        `SELECT devices.id, devices.name, sessions.expires_at
         FROM sessions JOIN devices ON devices.id = sessions.device_id
         WHERE sessions.digest = ? AND sessions.expires_at > ?`,
      )
      .get(digest(token), Date.now());
    if (typeof row?.id !== "string" || typeof row.expires_at !== "number") return;
    return {
      deviceId: row.id,
      name: typeof row.name === "string" ? row.name : null,
      expiresAt: row.expires_at,
    };
  }

  trustedDevice(deviceId: string): { name: string | null } | undefined {
    const row = this.#open().prepare("SELECT name FROM devices WHERE id = ?").get(deviceId);
    if (row) return { name: typeof row.name === "string" ? row.name : null };
  }

  trustedDeviceIds(): string[] {
    return this.#open()
      .prepare("SELECT id FROM devices ORDER BY id")
      .all()
      .flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  }

  revoked(deviceId: string): boolean {
    return (
      this.#open().prepare("SELECT 1 FROM revoked_devices WHERE id = ?").get(deviceId) !== undefined
    );
  }

  watch(onChange: () => void): () => void {
    const watcher = watch(this.#directory, (_event, name) => {
      if (name?.startsWith(ACCESS_DATABASE_FILE)) onChange();
    });
    watcher.unref();
    return () => watcher.close();
  }

  close(): void {
    this.#database?.close();
    this.#database = undefined;
  }
}
