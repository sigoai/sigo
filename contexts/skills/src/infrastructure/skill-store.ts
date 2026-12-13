import type { SqliteStore } from "@sigo/sqlite-store";

import { createSkillMainMethods, type SkillMainMethods } from "./skill-store-main.ts";
import {
  createSkillRevocationMethods,
  type SkillRevocationMethods,
} from "./skill-store-revocation.ts";

export type {
  BotSkillBindingRow,
  CommitSkillVersionInput,
  CommitSkillVersionResult,
  StoredSkillRow,
} from "./skill-store-records.ts";

export interface SkillStore extends SkillMainMethods, SkillRevocationMethods {
  readonly sqlite: SqliteStore;
}

/** Construct the authoritative SQLite repository for `@sigo/skills` over `bots.sqlite`. */
export function createSkillStore(sqlite: SqliteStore): SkillStore {
  const main = createSkillMainMethods(sqlite);
  return {
    sqlite,
    ...main,
    ...createSkillRevocationMethods(
      sqlite,
      (skillId, exec) => main.getSkillById(skillId, exec),
      (versionId, exec) => main.getVersionById(versionId, exec),
    ),
  };
}
