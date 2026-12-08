import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { SKILLS_NAMESPACE, SKILLS_TABLE_PREFIX } from "../contract.ts";

/**
 * Forward-only namespaced SQLite migrations for `@sigo/skills` inside `bots.sqlite` (ADR-0031).
 * Every table and index strictly begins with `skill_`.
 */
export const SKILL_MIGRATIONS: NamespaceMigrationSet = {
  namespace: SKILLS_NAMESPACE,
  prefix: SKILLS_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "create_skills_tables",
      sql: `
        CREATE TABLE skill_skills (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          user_authored_description INTEGER NOT NULL DEFAULT 1,
          source_kind TEXT NOT NULL,
          tainted INTEGER NOT NULL DEFAULT 0,
          taint_source TEXT,
          forked_from_official_slug TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          active_version_id TEXT,
          active_version_number INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX skill_skills_slug_idx
          ON skill_skills (slug);

        CREATE INDEX skill_skills_enabled_idx
          ON skill_skills (enabled, updated_at DESC);

        CREATE TABLE skill_versions (
          id TEXT PRIMARY KEY,
          skill_id TEXT NOT NULL REFERENCES skill_skills(id) ON DELETE CASCADE,
          version_number INTEGER NOT NULL,
          content_sha256 TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          user_authored_description INTEGER NOT NULL DEFAULT 1,
          skill_markdown TEXT NOT NULL,
          references_json TEXT NOT NULL,
          source_kind TEXT NOT NULL,
          tainted INTEGER NOT NULL DEFAULT 0,
          taint_source TEXT,
          origin_turn_id TEXT,
          parent_version_id TEXT,
          derived_from_skill_id TEXT,
          derived_from_version_id TEXT,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          revoked_at INTEGER,
          revocation_id TEXT,
          UNIQUE (skill_id, version_number)
        );

        CREATE INDEX skill_versions_skill_idx
          ON skill_versions (skill_id, version_number DESC);

        CREATE INDEX skill_versions_derived_skill_idx
          ON skill_versions (derived_from_skill_id)
          WHERE derived_from_skill_id IS NOT NULL;

        CREATE INDEX skill_versions_derived_version_idx
          ON skill_versions (derived_from_version_id)
          WHERE derived_from_version_id IS NOT NULL;

        CREATE TABLE skill_bot_bindings (
          bot_id TEXT NOT NULL,
          skill_ref TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (bot_id, skill_ref)
        );

        CREATE INDEX skill_bot_bindings_bot_idx
          ON skill_bot_bindings (bot_id, enabled);

        CREATE TABLE skill_revocations (
          id TEXT PRIMARY KEY,
          root_skill_id TEXT NOT NULL,
          root_version_id TEXT,
          reason TEXT NOT NULL,
          affected_json TEXT NOT NULL,
          executed_at INTEGER NOT NULL
        );

        CREATE INDEX skill_revocations_root_idx
          ON skill_revocations (root_skill_id, executed_at DESC);
      `,
    },
  ],
};
