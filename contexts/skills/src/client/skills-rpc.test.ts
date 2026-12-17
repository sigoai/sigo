import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import {
  deleteSkill,
  discoverCheckoutSkills,
  executeSkillRevocation,
  exportSkill,
  forkOfficialSkill,
  getSkill,
  getSkillCatalog,
  importSkill,
  listSkills,
  listSkillVersions,
  previewSkillRevocation,
  saveSkill,
  toggleSkill,
} from "../client.ts";

// Contract of `sigo.skills.v1.SkillsService` as the shared client sends and reads it.

const summary = {
  id: "skill-1",
  slug: "release-notes",
  name: "Release notes",
  description: "Write release notes.",
  userAuthoredDescription: true,
  sourceKind: "user",
  trustStatus: "trusted",
  tainted: false,
  enabled: true,
  enabledForBot: true,
  inCatalog: true,
  activeVersionNumber: 1,
  versionCount: 1,
  referenceCount: 1,
  readOnly: false,
  createdAt: 10,
  updatedAt: 20,
};
const version = {
  id: "version-1",
  skillId: "skill-1",
  versionNumber: 1,
  contentSha256: "c".repeat(64),
  name: "Release notes",
  description: "Write release notes.",
  userAuthoredDescription: true,
  skillMarkdown: "# Release notes",
  references: [{ path: "style.md", content: "Be brief." }],
  sourceKind: "user",
  tainted: false,
  createdBy: "user",
  createdAt: 10,
};
const catalog = {
  entries: [],
  excludedTaintedCount: 2,
  truncatedCount: 0,
  estimatedTokens: 12,
  maxTokens: 2_000,
  promptText: "Skills",
};
const detail = {
  summary,
  skillMarkdown: "# Release notes",
  references: version.references,
  versions: [version],
};
const decodedDetail = {
  ...summary,
  skillMarkdown: "# Release notes",
  references: version.references,
  versions: [version],
};

function record(reply: unknown) {
  const calls: Pick<FakeRpcCall, "method" | "input">[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    calls.push({ method, input });
    return reply;
  });
  return { rpc, calls };
}

test("reading Skills sends the Bot and checkout scope and decodes summaries, versions, and catalog", async () => {
  const list = record({ skills: [summary], catalog });
  await expect(listSkills(list.rpc, { botId: "bot-1" })).resolves.toEqual({
    skills: [summary],
    catalog,
  });
  expect(list.calls).toEqual([{ method: "ListSkills", input: { botId: "bot-1" } }]);

  const get = record({ skill: detail });
  await expect(
    getSkill(get.rpc, { slugOrId: "release-notes", checkoutRoot: "/repo" }),
  ).resolves.toEqual({ skill: decodedDetail });
  expect(get.calls).toEqual([
    { method: "GetSkill", input: { slugOrId: "release-notes", checkoutRoot: "/repo" } },
  ]);

  const versions = record({ versions: [{ ...version, revokedAt: 99, revocationId: "rev-1" }] });
  await expect(listSkillVersions(versions.rpc, { skillId: "skill-1" })).resolves.toEqual({
    versions: [{ ...version, revokedAt: 99, revocationId: "rev-1" }],
  });

  const discovered = record({ checkoutRoot: "/repo", skills: [summary] });
  await expect(discoverCheckoutSkills(discovered.rpc, { checkoutRoot: "/repo" })).resolves.toEqual({
    checkoutRoot: "/repo",
    skills: [summary],
  });

  const snapshot = record({ catalog });
  await expect(getSkillCatalog(snapshot.rpc, { maxTokens: 500 })).resolves.toEqual({ catalog });
  expect(snapshot.calls).toEqual([{ method: "GetSkillCatalog", input: { maxTokens: 500 } }]);
});

test("writing Skills sends only the fields that were set and decodes the saved version", async () => {
  const reply = { skill: detail, version };
  const decoded = { skill: decodedDetail, version };

  const save = record(reply);
  const draft = { slug: "release-notes", name: "Release notes", description: "Notes", body: "# R" };
  await expect(saveSkill(save.rpc, { ...draft, botId: "bot-1" })).resolves.toEqual(decoded);
  expect(save.calls).toEqual([
    { method: "SaveSkill", input: { ...draft, references: [], botId: "bot-1" } },
  ]);

  const imported = record(reply);
  await importSkill(imported.rpc, {
    skillMarkdown: "# Skill",
    references: [{ path: "a.md", content: "A" }],
  });
  expect(imported.calls).toEqual([
    {
      method: "ImportSkill",
      input: { skillMarkdown: "# Skill", references: [{ path: "a.md", content: "A" }] },
    },
  ]);

  const fork = record(reply);
  await expect(
    forkOfficialSkill(fork.rpc, { officialSlug: "issue-to-pr", newSlug: "my-pr" }),
  ).resolves.toEqual(decoded);
  expect(fork.calls).toEqual([
    { method: "ForkOfficialSkill", input: { officialSlug: "issue-to-pr", newSlug: "my-pr" } },
  ]);

  const toggle = record({ skill: summary });
  await expect(toggleSkill(toggle.rpc, { skillRef: "skill-1", enabled: false })).resolves.toEqual({
    skill: summary,
  });
  expect(toggle.calls).toEqual([
    { method: "ToggleSkill", input: { skillRef: "skill-1", enabled: false } },
  ]);

  const removed = record({ deleted: true, skillId: "skill-1" });
  await expect(deleteSkill(removed.rpc, { skillId: "skill-1" })).resolves.toEqual({
    deleted: true,
    skillId: "skill-1",
  });
});

test("export and revocation decode the bundle and every affected Skill", async () => {
  const exported = record({
    bundle: {
      slug: "release-notes",
      name: "Release notes",
      description: "Notes",
      skillMarkdown: "# R",
      references: [],
    },
    exportedPath: "/tmp/release-notes",
  });
  await expect(exportSkill(exported.rpc, { slugOrId: "release-notes" })).resolves.toEqual({
    bundle: {
      formatVersion: 1,
      slug: "release-notes",
      name: "Release notes",
      description: "Notes",
      skillMarkdown: "# R",
      references: [],
    },
    exportedPath: "/tmp/release-notes",
  });

  const affected = {
    skillId: "skill-1",
    slug: "release-notes",
    name: "Release notes",
    currentVersionId: "version-2",
    currentVersionNumber: 2,
    action: "revert",
    revertToVersionId: "version-1",
    revertToVersionNumber: 1,
    depth: 1,
  };
  const preview = {
    rootSkillId: "root",
    rootSlug: "root-skill",
    affectedSkills: [affected],
    totalAffected: 1,
  };
  await expect(
    previewSkillRevocation(record({ preview }).rpc, { skillId: "root" }),
  ).resolves.toEqual({ preview });

  const result = {
    revocationId: "rev-1",
    rootSkillId: "root",
    rootSlug: "root-skill",
    revertedCount: 1,
    disabledCount: 0,
    affectedSkills: [affected],
    executedAt: 50,
  };
  const execute = record({ result });
  await expect(
    executeSkillRevocation(execute.rpc, { skillId: "root", reason: "Unsafe" }),
  ).resolves.toEqual({ result });
  expect(execute.calls).toEqual([
    { method: "ExecuteRevocation", input: { skillId: "root", reason: "Unsafe" } },
  ]);
});

test("a reply without its Skill or with an unknown source kind is rejected, and RPC errors pass through", async () => {
  await expect(getSkill(record({}).rpc, { slugOrId: "gone" })).rejects.toThrow("SkillDetail");
  await expect(
    toggleSkill(record({ skill: { ...summary, sourceKind: "future" } }).rpc, {
      skillRef: "skill-1",
      enabled: true,
    }),
  ).rejects.toThrow("invalid_value");
  const refused = new Error("refused");
  const rpc = createFakeRpcClient(() => {
    throw refused;
  });
  await expect(deleteSkill(rpc, { skillId: "skill-1" })).rejects.toBe(refused);
});
