import { z } from "zod";

import {
  PROJECT_EVENTS_COLLECTION,
  PROJECT_RESTORE_WINDOW_MS,
  PROJECTS_COLLECTION,
} from "../project-contract.ts";
import { PROJECT_DECISIONS_COLLECTION } from "../project-decision-contract.ts";
import { PROJECT_EVIDENCE_COLLECTION } from "../project-evidence-contract.ts";
import { PROJECT_OUTCOMES_COLLECTION } from "../project-outcome-contract.ts";
import { projectPurgeAlarmOwner } from "./workspace-project-mutations.ts";
import { removeProjectPins } from "./workspace-project-pins.ts";
import {
  emitProject,
  projectColumns,
  readStoredProject,
  writeProjectEvent,
} from "./workspace-project-rows.ts";
import type { WorkspaceHookContext } from "./workspace-store-kernel.ts";

// Project retention and membership hooks: purge expired Projects and clear a departing lead.

const entityIdRow = z.object({ id: z.string() });

export async function purgeExpiredProjects(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const rows = system.tx.all(
      "SELECT id FROM projects WHERE deleted_at <= ?",
      system.now - PROJECT_RESTORE_WINDOW_MS,
    );
    for (const raw of rows) {
      const { id } = entityIdRow.parse(raw);
      system.clearProjectReferences(id);
      removeProjectPins(system, { projectId: id });
      for (const row of system.tx.all("SELECT id FROM project_outcomes WHERE project_id = ?", id)) {
        const outcomeId = entityIdRow.parse(row).id;
        for (const evidence of system.tx.all(
          "DELETE FROM project_evidence WHERE outcome_id = ? RETURNING id",
          outcomeId,
        )) {
          system.emitChange({
            collection: PROJECT_EVIDENCE_COLLECTION,
            op: "delete",
            entityId: entityIdRow.parse(evidence).id,
            payload: null,
          });
        }
        system.emitChange({
          collection: PROJECT_OUTCOMES_COLLECTION,
          op: "delete",
          entityId: outcomeId,
          payload: null,
        });
      }
      system.tx.run("DELETE FROM project_outcomes WHERE project_id = ?", id);
      for (const row of system.tx.all(
        "SELECT id FROM project_decisions WHERE project_id = ?",
        id,
      )) {
        system.emitChange({
          collection: PROJECT_DECISIONS_COLLECTION,
          op: "delete",
          entityId: entityIdRow.parse(row).id,
          payload: null,
        });
      }
      system.tx.run("DELETE FROM project_decisions WHERE project_id = ?", id);
      for (const row of system.tx.all("SELECT id FROM project_events WHERE project_id = ?", id)) {
        system.emitChange({
          collection: PROJECT_EVENTS_COLLECTION,
          op: "delete",
          entityId: entityIdRow.parse(row).id,
          payload: null,
        });
      }
      system.tx.run("DELETE FROM project_events WHERE project_id = ?", id);
      system.tx.run("DELETE FROM projects WHERE id = ?", id);
      system.emitChange({
        collection: PROJECTS_COLLECTION,
        op: "delete",
        entityId: id,
        payload: null,
      });
      system.cancelAlarm(projectPurgeAlarmOwner(id));
      system.emitLifecycleEvent({
        kind: "entity_purged",
        workspaceId: system.workspaceId,
        entityType: "project",
        entityId: id,
        actorAccountId: null,
        now: system.now,
      });
    }
  });
}

export async function clearProjectLead(
  ctx: WorkspaceHookContext,
  accountId: string,
  previousName: string | null,
  reason: "removed" | "demoted",
): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    removeProjectPins(system, { accountId });
    const projects = system.tx
      .all(`SELECT ${projectColumns} FROM projects WHERE lead_account_id = ?`, accountId)
      .map(readStoredProject);
    if (!projects.length) return;
    system.tx.run(
      "UPDATE projects SET lead_account_id = NULL, updated_at = ? WHERE lead_account_id = ?",
      system.now,
      accountId,
    );
    for (const project of projects) {
      emitProject(system, { ...project, leadAccountId: null, updatedAt: system.now });
      writeProjectEvent(system, {
        projectId: project.id,
        kind: "lead",
        actorAccountId: null,
        actorName: null,
        fromValue: accountId,
        details: { kind: "lead", fromName: previousName, toName: null, reason },
        toValue: null,
      });
    }
  });
}
