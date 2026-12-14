import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { DetectedCliAgent } from "../contract.ts";
import { mapHostRuntimeRow } from "./model-access-store-helpers.ts";

export interface CliRuntimeMethods {
  listCliDetections(executor?: SqliteExecutor): DetectedCliAgent[];
  saveCliDetections(agents: readonly DetectedCliAgent[], executor?: SqliteExecutor): void;
}

export function createCliRuntimeMethods(sqlite: SqliteStore): CliRuntimeMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  return {
    listCliDetections(executor) {
      return execOf(executor)
        .all("SELECT * FROM model_host_runtimes ORDER BY agent_id ASC")
        .map((row) => mapHostRuntimeRow(row));
    },

    saveCliDetections(agents, executor) {
      const exec = execOf(executor);
      for (const agent of agents) {
        exec.run(
          `INSERT INTO model_host_runtimes (
            agent_id, binary, display_name, status, executable_path, version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET
            binary = excluded.binary,
            display_name = excluded.display_name,
            status = excluded.status,
            executable_path = excluded.executable_path,
            version = excluded.version,
            updated_at = excluded.updated_at`,
          agent.id,
          agent.binary,
          agent.displayName,
          agent.status,
          agent.executablePath ?? null,
          agent.version ?? null,
          agent.updatedAt,
        );
      }
    },
  };
}
