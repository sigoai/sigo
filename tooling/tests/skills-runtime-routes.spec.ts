import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  deleteSkillResponseSchema,
  discoverCheckoutSkillsResponseSchema,
  exportSkillResponseSchema,
  getSkillCatalogResponseSchema,
  getSkillResponseSchema,
  listSkillsResponseSchema,
  listSkillVersionsResponseSchema,
  saveSkillResponseSchema,
  toggleSkillResponseSchema,
} from "../../contexts/skills/src/contract.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { SKILL_API_PATHS } from "./proto-backend/test-paths.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

// SIGO-868 black-box Runtime Skills routes test (ADR-0072 parity matrix section 8 gap):
// Exercises create, edit, version history, disk sync, toggle, export (bundle + directory),
// delete, and repository checkout discovery (with symlink-escape rejection) solely through
// public Runtime routes without importing any server internals.

const hc = process.env.SIGO_TEST_HC;

test.describe("Skills Runtime Routes (SIGO-868)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary");
  test.setTimeout(60_000);

  test("creates, edits, versions, toggles, exports, deletes a Skill, and discovers checkout skills", async () => {
    const root = mkdtempSync("/tmp/sigo-skills-routes-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: LocalEnvironment | undefined;

    try {
      const terminals = core.start();
      await writeSpaces(socket, [space("sp-work", "sigo", terminals.shell)]);

      localEnv = await startLocalEnvironment({
        root,
        coreSocket: socket,
      });
      const owner = await localEnv.owner();
      const skillsDir = join(root, "state", "skills");

      // 1. Official skill write protection returns 409 official_skill_read_only.
      const readOnlyRes = await owner(SKILL_API_PATHS.save, {
        slug: "issue-to-pr",
        name: "Attempt Overwrite",
        description: "Should fail",
        body: "# Should fail",
      });
      expect(readOnlyRes.status).toBe(409);
      expect(await readOnlyRes.json()).toEqual({ error: "official_skill_read_only" });

      // 2. Create a new Skill (v1) with a whitelisted reference file and verify disk sync.
      const createRes = await owner(SKILL_API_PATHS.save, {
        slug: "release-checklist",
        name: "Release Checklist",
        description: "Verify release artifacts before tagging.",
        body: "# Release Checklist\n\n1. Run full checks.",
        references: [
          {
            path: "references/steps.md",
            content: "# Steps\n- Build\n- Verify\n",
          },
        ],
      });
      expect(createRes.status).toBe(200);
      const created = saveSkillResponseSchema.parse(await createRes.json());
      expect(created.skill.slug).toBe("release-checklist");
      expect(created.skill.activeVersionNumber).toBe(1);
      expect(created.skill.inCatalog).toBe(true);
      expect(created.version.versionNumber).toBe(1);
      expect(existsSync(join(skillsDir, "release-checklist", "SKILL.md"))).toBe(true);
      expect(
        readFileSync(join(skillsDir, "release-checklist", "references", "steps.md"), "utf8"),
      ).toContain("- Verify");

      // 3. Edit the Skill to save v2 and verify versions + get + disk sync update.
      const editRes = await owner(SKILL_API_PATHS.save, {
        slug: "release-checklist",
        name: "Release Checklist v2",
        description: "Verify release artifacts and checksums before tagging.",
        body: "# Release Checklist v2\n\n1. Run full checks.\n2. Verify SHA-256.",
        references: [
          {
            path: "references/steps.md",
            content: "# Steps v2\n- Build\n- Verify SHA-256\n",
          },
        ],
      });
      expect(editRes.status).toBe(200);
      const edited = saveSkillResponseSchema.parse(await editRes.json());
      expect(edited.skill.activeVersionNumber).toBe(2);
      expect(edited.skill.versionCount).toBe(2);
      expect(edited.version.versionNumber).toBe(2);
      expect(edited.version.parentVersionId).toBe(created.version.id);
      expect(readFileSync(join(skillsDir, "release-checklist", "SKILL.md"), "utf8")).toContain(
        "Verify SHA-256",
      );

      const versionsRes = await owner(SKILL_API_PATHS.listVersions, {
        skillId: created.skill.id,
      });
      expect(versionsRes.status).toBe(200);
      const { versions } = listSkillVersionsResponseSchema.parse(await versionsRes.json());
      expect(versions.map((v) => v.versionNumber)).toEqual([2, 1]);

      const getRes = await owner(SKILL_API_PATHS.get, { slugOrId: "release-checklist" });
      expect(getRes.status).toBe(200);
      const fetched = getSkillResponseSchema.parse(await getRes.json());
      expect(fetched.skill.name).toBe("Release Checklist v2");
      expect(fetched.skill.versions).toHaveLength(2);

      // 4. Toggle disabled removes disk sync and catalog entry; re-enabling restores both.
      const disableRes = await owner(SKILL_API_PATHS.toggle, {
        skillRef: created.skill.id,
        enabled: false,
      });
      expect(disableRes.status).toBe(200);
      const disabled = toggleSkillResponseSchema.parse(await disableRes.json());
      expect(disabled.skill.enabled).toBe(false);
      expect(disabled.skill.inCatalog).toBe(false);
      expect(existsSync(join(skillsDir, "release-checklist"))).toBe(false);

      const catalogDisabledRes = await owner(SKILL_API_PATHS.catalog, {});
      expect(catalogDisabledRes.status).toBe(200);
      const catalogDisabled = getSkillCatalogResponseSchema.parse(await catalogDisabledRes.json());
      expect(catalogDisabled.catalog.entries.some((e) => e.slug === "release-checklist")).toBe(
        false,
      );

      const enableRes = await owner(SKILL_API_PATHS.toggle, {
        skillRef: created.skill.id,
        enabled: true,
      });
      expect(enableRes.status).toBe(200);
      const enabled = toggleSkillResponseSchema.parse(await enableRes.json());
      expect(enabled.skill.enabled).toBe(true);
      expect(existsSync(join(skillsDir, "release-checklist", "SKILL.md"))).toBe(true);

      // 5. Export the Skill bundle and write it to a target directory on disk.
      const exportTarget = join(root, "exported-skills");
      const exportRes = await owner(SKILL_API_PATHS.exportSkill, {
        slugOrId: "release-checklist",
        targetDirectory: exportTarget,
      });
      expect(exportRes.status).toBe(200);
      const exported = exportSkillResponseSchema.parse(await exportRes.json());
      expect(exported.bundle.slug).toBe("release-checklist");
      expect(exported.bundle.references).toHaveLength(1);
      const exportedPath = exported.exportedPath;
      expect(exportedPath).toBeTruthy();
      if (!exportedPath) throw new Error("Expected exportedPath to be populated.");
      expect(existsSync(join(exportedPath, "SKILL.md"))).toBe(true);
      expect(readFileSync(join(exportedPath, "references", "steps.md"), "utf8")).toContain(
        "Verify SHA-256",
      );

      // 6. Delete the Skill and verify disk removal + 404 on subsequent get.
      const deleteRes = await owner(SKILL_API_PATHS.delete, { skillId: created.skill.id });
      expect(deleteRes.status).toBe(200);
      const deleted = deleteSkillResponseSchema.parse(await deleteRes.json());
      expect(deleted.deleted).toBe(true);
      expect(existsSync(join(skillsDir, "release-checklist"))).toBe(false);

      const afterDeleteGet = await owner(SKILL_API_PATHS.get, { slugOrId: "release-checklist" });
      expect(afterDeleteGet.status).toBe(404);
      expect(await afterDeleteGet.json()).toEqual({ error: "skill_not_found" });

      // 7. Discover a read-only Skill from a repository checkout `.agents/skills/` while refusing symlinks.
      const checkoutRoot = join(root, "sample-repo");
      const checkoutSkillDir = join(checkoutRoot, ".agents", "skills", "repo-audit");
      mkdirSync(join(checkoutSkillDir, "references"), { recursive: true });
      writeFileSync(
        join(checkoutSkillDir, "SKILL.md"),
        "---\nname: Repo Audit\ndescription: Inspect repository invariants.\n---\n\n# Repo Audit\n",
        "utf8",
      );
      writeFileSync(
        join(checkoutSkillDir, "references", "rules.md"),
        "# Audit Rules\n- Keep boundaries clean.\n",
        "utf8",
      );
      const outsideSecret = join(root, "secret.txt");
      writeFileSync(outsideSecret, "DO NOT LEAK", "utf8");
      symlinkSync(outsideSecret, join(checkoutSkillDir, "references", "escape.txt"));

      const discoverRes = await owner(SKILL_API_PATHS.discoverCheckout, { checkoutRoot });
      expect(discoverRes.status).toBe(200);
      const discovered = discoverCheckoutSkillsResponseSchema.parse(await discoverRes.json());
      expect(discovered.checkoutRoot).toBe(checkoutRoot);
      expect(discovered.skills).toHaveLength(1);
      expect(discovered.skills[0]?.slug).toBe("repo-audit");
      expect(discovered.skills[0]?.readOnly).toBe(true);
      expect(discovered.skills[0]?.referenceCount).toBe(1);

      const listWithCheckoutRes = await owner(SKILL_API_PATHS.list, { checkoutRoot });
      expect(listWithCheckoutRes.status).toBe(200);
      const listed = listSkillsResponseSchema.parse(await listWithCheckoutRes.json());
      expect(
        listed.skills.some((s) => s.slug === "repo-audit" && s.sourceKind === "checkout"),
      ).toBe(true);

      const getCheckoutRes = await owner(SKILL_API_PATHS.get, {
        slugOrId: "repo-audit",
        checkoutRoot,
      });
      expect(getCheckoutRes.status).toBe(200);
      const checkoutDetail = getSkillResponseSchema.parse(await getCheckoutRes.json());
      expect(checkoutDetail.skill.references.map((r) => r.path)).toEqual(["references/rules.md"]);
    } finally {
      await localEnv?.dispose();
      try {
        core.stop();
      } catch {
        // Core may already have exited during cleanup.
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
