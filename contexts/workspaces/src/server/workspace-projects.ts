import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  PROJECT_EVENTS_COLLECTION,
  PROJECTS_COLLECTION,
  RESTORE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
} from "../project-contract.ts";
import {
  PROJECT_DECISIONS_COLLECTION,
  ADD_DECISION_MUTATION,
  UPDATE_DECISION_MUTATION,
  TAKE_BACK_DECISION_MUTATION,
  RESTORE_DECISION_MUTATION,
} from "../project-decision-contract.ts";
import {
  ADD_EVIDENCE_MUTATION,
  REMOVE_EVIDENCE_MUTATION,
  PROJECT_EVIDENCE_COLLECTION,
} from "../project-evidence-contract.ts";
import {
  projectLinkLookupSchema,
  projectLinkReference,
  RESOLVE_PROJECT_LINK_QUERY,
} from "../project-links.ts";
import {
  MARK_MET_MUTATION,
  REOPEN_OUTCOME_MUTATION,
  UPDATE_OUTCOME_MUTATION,
  MOVE_OUTCOME_MUTATION,
  DELETE_OUTCOME_MUTATION,
  ADD_OUTCOME_MUTATION,
  PROJECT_OUTCOMES_COLLECTION,
} from "../project-outcome-contract.ts";
import {
  PINNED_PROJECTS_QUERY,
  PROJECT_PINS_COLLECTION,
  SET_PROJECT_PIN_MUTATION,
} from "../project-pin-contract.ts";
import { PROJECTS_SYNC_CONTRACT } from "../project-sync-contract.ts";
import {
  addDecision,
  changeDecision,
  readProjectDecisions,
} from "./workspace-project-decisions.ts";
import { changeEvidence, readProjectEvidence } from "./workspace-project-evidence.ts";
import { clearProjectLead, purgeExpiredProjects } from "./workspace-project-lifecycle.ts";
import {
  publishPlannedProjects,
  moveProjectBodies,
  type ImportDocument,
} from "./workspace-project-migration.ts";
import {
  handleCreateProject,
  handleProjectLifecycle,
  handleUpdateProject,
} from "./workspace-project-mutations.ts";
import { addOutcome, changeOutcome, readProjectOutcomes } from "./workspace-project-outcomes.ts";
import { readPinnedProjects, readProjectPins, setProjectPin } from "./workspace-project-pins.ts";
import {
  projectColumns,
  readProjectEvents,
  readProjects,
  readStoredProject,
} from "./workspace-project-rows.ts";
import type { WorkspaceContentModule } from "./workspace-store-kernel.ts";

export {
  readActiveProject,
  readProject,
  readProjects,
  writeProjectEvent,
  type ProjectWriteContext,
} from "./workspace-project-rows.ts";
export { persistProjectUpdate, startProjectForTask } from "./workspace-project-mutations.ts";

export function createProjectsWorkspaceModule(
  importDocument?: ImportDocument,
): WorkspaceContentModule {
  return {
    name: "projects",
    syncContract: PROJECTS_SYNC_CONTRACT,
    migrations: {
      namespace: "projects",
      prefix: "project_",
      primaryTable: PROJECTS_COLLECTION,
      migrations: [
        {
          version: 1,
          name: "create_project_items",
          sql: `
          CREATE TABLE project_items (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            summary TEXT NOT NULL,
            icon TEXT,
            status TEXT NOT NULL,
            lead_account_id TEXT,
            target_date TEXT,
            repositories TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX project_items_lead ON project_items (lead_account_id);
        `,
        },
        {
          version: 2,
          name: "rename_project_items_to_projects",
          sql: `
            ALTER TABLE project_items RENAME TO projects;
            DROP INDEX project_items_lead;
            CREATE INDEX project_lead_idx ON projects (lead_account_id);
          `,
        },
        {
          version: 3,
          name: "add_project_lifecycle_and_events",
          sql: `
            ALTER TABLE projects ADD COLUMN short_id TEXT NOT NULL DEFAULT '';
            UPDATE projects SET short_id = lower(substr(id, 1, 8) || substr(id, 10, 4));
            -- Keep the first legacy ID per prefix. Assign the rest unused 12-digit hex values.
            -- With N rows there are at least as many free values in [0, N) as duplicate rows.
            WITH RECURSIVE
              ranked_projects AS (
                SELECT id, row_number() OVER (PARTITION BY short_id ORDER BY id) AS prefix_position
                FROM projects
              ),
              collisions AS (
                SELECT id, row_number() OVER (ORDER BY id) AS slot
                FROM ranked_projects WHERE prefix_position > 1
              ),
              candidates(value) AS (
                SELECT 0 WHERE EXISTS (SELECT 1 FROM collisions)
                UNION ALL
                SELECT value + 1 FROM candidates WHERE value + 1 < (SELECT count(*) FROM projects)
              ),
              available AS (
                SELECT printf('%012x', value) AS short_id, row_number() OVER (ORDER BY value) AS slot
                FROM candidates
                WHERE printf('%012x', value) NOT IN (SELECT short_id FROM projects)
              )
            UPDATE projects SET short_id = available.short_id
            FROM collisions JOIN available USING (slot)
            WHERE projects.id = collisions.id;
            CREATE UNIQUE INDEX project_short_id_idx ON projects (short_id);
            ALTER TABLE projects ADD COLUMN color TEXT NOT NULL DEFAULT 'tile-1';
            ALTER TABLE projects ADD COLUMN brief_markdown TEXT NOT NULL DEFAULT '';
            ALTER TABLE projects ADD COLUMN created_by TEXT;
            ALTER TABLE projects ADD COLUMN started_at INTEGER;
            ALTER TABLE projects ADD COLUMN closed_at INTEGER;
            ALTER TABLE projects ADD COLUMN deleted_at INTEGER;
            ALTER TABLE projects ADD COLUMN deleted_by TEXT;
            ALTER TABLE projects ADD COLUMN deleted_by_name TEXT;
            CREATE TABLE project_events (
              id TEXT PRIMARY KEY,
              project_id TEXT NOT NULL REFERENCES projects(id),
              kind TEXT NOT NULL,
              actor_account_id TEXT,
              actor_name TEXT,
              from_value TEXT,
              to_value TEXT,
              created_at INTEGER NOT NULL
            );
            CREATE INDEX project_event_time_idx ON project_events (project_id, created_at DESC, id DESC);
          `,
        },
        {
          version: 4,
          name: "index_deleted_projects",
          sql: "CREATE INDEX project_deleted_at_idx ON projects (deleted_at) WHERE deleted_at IS NOT NULL",
        },
        {
          version: 5,
          name: "add_project_outcomes",
          sql: `
            CREATE TABLE project_outcomes (
              id TEXT PRIMARY KEY,
              project_id TEXT NOT NULL REFERENCES projects(id),
              sentence TEXT NOT NULL,
              order_key TEXT NOT NULL,
              met_by TEXT,
              met_at INTEGER,
              deleted_at INTEGER,
              CHECK ((met_by IS NULL) = (met_at IS NULL))
            );
            CREATE INDEX project_outcome_order_idx ON project_outcomes (project_id, order_key);
          `,
        },
        {
          version: 6,
          name: "order_project_events_within_a_millisecond",
          sql: `
            ALTER TABLE project_events ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 0;
            DROP INDEX project_event_time_idx;
            CREATE INDEX project_event_time_idx ON project_events (project_id, created_at DESC, ordinal DESC, id DESC);
          `,
        },
        {
          version: 7,
          name: "plan_backlog_projects",
          sql: `
            UPDATE projects SET status = 'planned' WHERE status = 'backlog';
            UPDATE project_events SET from_value = 'planned' WHERE kind = 'status' AND from_value = 'backlog';
            UPDATE project_events SET to_value = 'planned' WHERE kind = 'status' AND to_value = 'backlog';

            -- A receipt keeps its result even when the kernel drops the old change log.
            UPDATE ws_mutations SET result_json = json_set(result_json, '$.project.status', 'planned')
              WHERE mutation_type IN ('projects.create', 'projects.update', 'projects.delete', 'projects.restore')
              AND json_extract(result_json, '$.project.status') = 'backlog';

            -- Early v9 receipts reference the retained changes by sequence.
            UPDATE ws_changes SET payload = json_set(payload, '$.status', 'planned')
              WHERE collection = 'projects' AND json_extract(payload, '$.status') = 'backlog';
            UPDATE ws_changes SET payload = json_set(payload, '$.fromValue', 'planned')
              WHERE collection = 'project_events' AND json_extract(payload, '$.kind') = 'status'
              AND json_extract(payload, '$.fromValue') = 'backlog';
            UPDATE ws_changes SET payload = json_set(payload, '$.toValue', 'planned')
              WHERE collection = 'project_events' AND json_extract(payload, '$.kind') = 'status'
              AND json_extract(payload, '$.toValue') = 'backlog';
          `,
        },
        {
          version: 8,
          name: "publish_planned_project_history",
          sql: publishPlannedProjects,
        },
        {
          version: 9,
          name: "add_outcome_note",
          sql: "ALTER TABLE project_outcomes ADD COLUMN note TEXT",
        },
        {
          version: 10,
          name: "move_project_bodies_to_documents",
          sql: (tx) => moveProjectBodies(tx, importDocument),
        },
        {
          version: 11,
          name: "add_project_evidence",
          sql: `
            CREATE TABLE project_evidence (
              id TEXT PRIMARY KEY,
              outcome_id TEXT NOT NULL REFERENCES project_outcomes(id),
              created_at INTEGER NOT NULL,
              value TEXT NOT NULL
            );
            CREATE INDEX project_evidence_outcome_idx ON project_evidence (outcome_id);
          `,
        },
        {
          version: 12,
          name: "add_project_decisions",
          sql: `
            CREATE TABLE project_decisions (
              id TEXT PRIMARY KEY,
              project_id TEXT NOT NULL REFERENCES projects(id),
              text TEXT NOT NULL,
              author_account_id TEXT NOT NULL,
              created_at INTEGER NOT NULL,
              taken_back_at INTEGER
            );
            CREATE INDEX project_decision_time_idx ON project_decisions (project_id, created_at DESC, id DESC);
          `,
        },
        {
          version: 13,
          name: "add_project_pins",
          sql: `
            CREATE TABLE project_pins (
              account_id TEXT NOT NULL,
              project_id TEXT NOT NULL REFERENCES projects(id),
              id TEXT NOT NULL UNIQUE,
              PRIMARY KEY (account_id, project_id)
            );
            CREATE INDEX project_pins_project_idx ON project_pins (project_id);
          `,
        },
        {
          version: 14,
          name: "preserve_project_event_details",
          sql: "ALTER TABLE project_events ADD COLUMN details TEXT",
        },
      ],
    },
    mutations: {
      [SET_PROJECT_PIN_MUTATION]: setProjectPin,
      [ADD_EVIDENCE_MUTATION]: (ctx, raw) => changeEvidence(ctx, raw, true),
      [REMOVE_EVIDENCE_MUTATION]: (ctx, raw) => changeEvidence(ctx, raw, false),
      [ADD_DECISION_MUTATION]: addDecision,
      [UPDATE_DECISION_MUTATION]: (ctx, raw) => changeDecision(ctx, raw, "decision_updated"),
      [TAKE_BACK_DECISION_MUTATION]: (ctx, raw) => changeDecision(ctx, raw, "decision_taken_back"),
      [RESTORE_DECISION_MUTATION]: (ctx, raw) => changeDecision(ctx, raw, "decision_restored"),
      [DELETE_OUTCOME_MUTATION]: (ctx, raw) => changeOutcome(ctx, raw, "outcome_deleted"),
      [MOVE_OUTCOME_MUTATION]: (ctx, raw) => changeOutcome(ctx, raw, "outcome_moved"),
      [UPDATE_OUTCOME_MUTATION]: (ctx, raw) => changeOutcome(ctx, raw, "outcome_updated"),
      [MARK_MET_MUTATION]: (ctx, raw) => changeOutcome(ctx, raw, "outcome_met"),
      [REOPEN_OUTCOME_MUTATION]: (ctx, raw) => changeOutcome(ctx, raw, "outcome_reopened"),
      [ADD_OUTCOME_MUTATION]: addOutcome,
      [CREATE_PROJECT_MUTATION]: handleCreateProject,
      [UPDATE_PROJECT_MUTATION]: handleUpdateProject,
      [DELETE_PROJECT_MUTATION]: (ctx, payload) => handleProjectLifecycle(ctx, payload, "deleted"),
      [RESTORE_PROJECT_MUTATION]: (ctx, payload) =>
        handleProjectLifecycle(ctx, payload, "restored"),
    },
    queries: {
      [PINNED_PROJECTS_QUERY]: ({ store, actorAccountId }) =>
        readPinnedProjects(store, actorAccountId),
      [RESOLVE_PROJECT_LINK_QUERY]: ({ store }, input) => {
        const lookup = projectLinkLookupSchema.parse(input);
        const row =
          lookup.by === "id"
            ? store.get(`SELECT ${projectColumns} FROM projects WHERE id = ?`, lookup.value)
            : store.get(`SELECT ${projectColumns} FROM projects WHERE short_id = ?`, lookup.value);
        return row ? projectLinkReference(readStoredProject(row)) : null;
      },
    },
    readSnapshot: (tx, _key, accountId) => [
      { collection: PROJECT_PINS_COLLECTION, items: readProjectPins(tx, accountId) },
      { collection: PROJECTS_COLLECTION, items: readProjects(tx) },
      { collection: PROJECT_EVIDENCE_COLLECTION, items: readProjectEvidence(tx) },
      { collection: PROJECT_OUTCOMES_COLLECTION, items: readProjectOutcomes(tx) },
      { collection: PROJECT_DECISIONS_COLLECTION, items: readProjectDecisions(tx) },
      { collection: PROJECT_EVENTS_COLLECTION, items: readProjectEvents(tx) },
    ],
    onAlarm: purgeExpiredProjects,
    hooks: {
      onMemberRemoved: (ctx, { accountId, previousName }) =>
        clearProjectLead(ctx, accountId, previousName, "removed"),
      onMemberRoleChanged: async (ctx, { accountId, nextRole, previousName }) => {
        if (nextRole === "guest") await clearProjectLead(ctx, accountId, previousName, "demoted");
      },
    },
  };
}
