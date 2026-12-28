-- The Host daemon replica (workspace-replica.sqlite) of the last released contract v2, with five changes that were
-- queued offline and never sent. Written by the CLI and daemon of commit 45add09b3 against their own Service
-- (SIGO-1378) and dumped with sqlite3. Only the names of the Service, Account and Workspace were replaced.
-- SQLite makes its own sqlite_sequence, so those lines were left out.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE schema_migrations (
    namespace TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    checksum TEXT,
    PRIMARY KEY (namespace, version)
);
INSERT INTO schema_migrations VALUES('workspace_replica',1,'create_replica',1798397877231,'b8c55f8de8f4d2f4e7956fc43abe8e1c65080777e34c37252549eaf9496be095');
INSERT INTO schema_migrations VALUES('workspace_replica',2,'replicate_tasks',1798397877231,'e1d7d0981b61a726d71fa5695a386a15a7f13613bd5a376fe26b4002407dc6a9');
INSERT INTO schema_migrations VALUES('workspace_replica',3,'queue_workspace_mutations',1798397877232,'12cbebdf551f5cc1b9778fb3bfbac8e2e3644f069ae6143e630b376f2ce13141');
INSERT INTO schema_migrations VALUES('workspace_replica',4,'refresh_workspace_content_snapshot',1798397877232,'ce3381e912beb6017f6194752581b7aa3f2e75b58c77b4c45e5a544093e798c0');
INSERT INTO schema_migrations VALUES('workspace_replica',5,'stage_workspace_snapshots',1798397877232,'b94cee2842cfb4ca14198e7061e5a2d734f0f320ed69e7648e843189acf2df6a');
INSERT INTO schema_migrations VALUES('workspace_replica',6,'refresh_ordered_task_snapshot',1798397877232,'fec260a77a4f0c1fed9bac40b04dad47f4f9e069acabce1daf03c32c82ae6536');
INSERT INTO schema_migrations VALUES('workspace_replica',7,'rename_sub_task_order_key',1798397877232,'33155c53a700df18937c09dbbd966857b88975fc9236ffa2a783fd4e049cb0a4');
INSERT INTO schema_migrations VALUES('workspace_replica',8,'manual_task_order',1798397877232,'9fa693e9effa9cacad1a1ba0bf0809db321d15d592480d3f29d035264b471b8d');
INSERT INTO schema_migrations VALUES('workspace_replica',9,'record_contract_version',1798397877232,'74c95bdb2c7828a6caf46022509f482da7fc9fae941982c755dcf91e0e329ce8');
CREATE TABLE replica_scopes (
          id TEXT PRIMARY KEY,
          service TEXT NOT NULL,
          synced_at INTEGER NOT NULL,
          default_id TEXT
        );
INSERT INTO replica_scopes VALUES('["{service}","{account}"]','{service}',1798397877243,NULL);
CREATE TABLE replica_workspaces (
          scope_id TEXT NOT NULL REFERENCES replica_scopes(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, id)
        );
INSERT INTO replica_workspaces VALUES('["{service}","{account}"]','{workspace}','{"id":"{workspace}","name":"Payments","key":"PAY","color":"tile-1","version":1,"role":"member","memberCount":2,"membersCanInvite":true,"canInvite":true,"createdAt":1798397875821,"updatedAt":1798397875821}');
CREATE TABLE replica_revoked_receipts (
          scope_id TEXT NOT NULL,
          receipt_id TEXT NOT NULL,
          PRIMARY KEY (scope_id, receipt_id)
        );
CREATE TABLE replica_sync (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          synced_at INTEGER NOT NULL, needs_content_snapshot INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (scope_id, workspace_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
INSERT INTO replica_sync VALUES('["{service}","{account}"]','{workspace}',4,1798397877259,0);
CREATE TABLE replica_entities (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          number INTEGER,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, collection, id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_sync(scope_id, workspace_id)
            ON DELETE CASCADE
        );
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_comments','1280057a-b02e-4ab5-a0b0-457db373829f',NULL,'{"id":"1280057a-b02e-4ab5-a0b0-457db373829f","taskId":"7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad","body":"Confirmed on 17.2 as well.","authorId":"{account}","createdAt":1798397876100}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_comments','7c2c1e66-eb67-4087-aab6-fac8c319ee36',NULL,'{"id":"7c2c1e66-eb67-4087-aab6-fac8c319ee36","taskId":"7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad","body":"Only Safari 17 is affected. **Keep** Chrome unchanged.","authorId":"9658297e-6468-4945-9b9a-35e90d199dff","createdAt":1798397876064}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_comments','ca6c689c-98c2-4c86-831c-bee21e3d79a8',NULL,'{"id":"ca6c689c-98c2-4c86-831c-bee21e3d79a8","taskId":"7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad","body":"已确认。","authorId":"9658297e-6468-4945-9b9a-35e90d199dff","createdAt":1798397876133}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_accepted',NULL,'{"id":"status_accepted","name":"Accepted","nameKey":"accepted","description":"","color":"label-green","category":"completed","position":0,"roles":["accepted"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_backlog',NULL,'{"id":"status_backlog","name":"Backlog","nameKey":"backlog","description":"","color":"label-gray","category":"backlog","position":0,"roles":[],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_canceled',NULL,'{"id":"status_canceled","name":"Canceled","nameKey":"canceled","description":"","color":"label-gray","category":"canceled","position":0,"roles":["canceled"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_changes_requested',NULL,'{"id":"status_changes_requested","name":"Changes requested","nameKey":"changes requested","description":"","color":"label-red","category":"started","position":2,"roles":["changes_requested"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_duplicate',NULL,'{"id":"status_duplicate","name":"Duplicate","nameKey":"duplicate","description":"","color":"label-gray","category":"canceled","position":1,"roles":["duplicate"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_in_progress',NULL,'{"id":"status_in_progress","name":"In progress","nameKey":"in progress","description":"","color":"label-yellow","category":"started","position":0,"roles":["work_started"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_in_review',NULL,'{"id":"status_in_review","name":"In review","nameKey":"in review","description":"","color":"label-blue","category":"started","position":1,"roles":["review_requested"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','task_statuses','status_planned',NULL,'{"id":"status_planned","name":"Planned","nameKey":"planned","description":"","color":"label-gray","category":"unstarted","position":0,"roles":["new_task"],"mergedIntoId":null,"deletedAt":null,"createdBy":"","updatedBy":"","createdAt":0,"updatedAt":0}');
INSERT INTO replica_entities VALUES('["{service}","{account}"]','{workspace}','tasks','7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad',1,'{"id":"7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad","number":1,"identifier":"PAY-1","title":"Fix Safari pay click","statusId":"status_planned","priority":"none","ownerId":null,"dueDate":null,"descriptionMarkdown":"","descriptionSource":"client","projectId":null,"parentTaskId":null,"subTaskOrderKey":null,"manualOrderKey":"aVRq","labelIds":[],"createdBy":"9658297e-6468-4945-9b9a-35e90d199dff","createdAt":1798397876016,"updatedAt":1798397876016,"deletedAt":null,"deletedBy":null}');
CREATE TABLE replica_outbox (
          position INTEGER PRIMARY KEY AUTOINCREMENT,
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          mutation_id TEXT NOT NULL,
          mutation TEXT NOT NULL,
          queued_at INTEGER NOT NULL,
          first_attempt_at INTEGER,
          ack_seq INTEGER,
          result TEXT,
          error_code TEXT,
          finished_at INTEGER, archived INTEGER NOT NULL DEFAULT 0, contract_version INTEGER NOT NULL DEFAULT 1,
          UNIQUE (scope_id, workspace_id, mutation_id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
INSERT INTO replica_outbox VALUES(1,'["{service}","{account}"]','{workspace}','138a6a18-3756-4b3d-9819-b9284a89f05c','{"mutationId":"138a6a18-3756-4b3d-9819-b9284a89f05c","type":"tasks.comment","payload":{"id":"476e5669-3754-4a83-81fd-d16b4780f862","taskId":"7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad","body":"Mei''s comment from the tunnel.\n\nIt has **two** paragraphs, and 中文."}}',1798397878373,1798397878375,NULL,NULL,NULL,NULL,0,2);
INSERT INTO replica_outbox VALUES(2,'["{service}","{account}"]','{workspace}','87f63265-1b8d-49af-90b7-6dabb4d85f0a','{"mutationId":"87f63265-1b8d-49af-90b7-6dabb4d85f0a","type":"tasks.create","payload":{"id":"e07eda44-e86b-4af2-bcf0-a96193a5f5a5","title":"Mei''s Task from the tunnel"}}',1798397878388,NULL,NULL,NULL,NULL,NULL,0,2);
INSERT INTO replica_outbox VALUES(3,'["{service}","{account}"]','{workspace}','e7d9737d-634d-4d8e-b9c1-2f27bcf850fd','{"mutationId":"e7d9737d-634d-4d8e-b9c1-2f27bcf850fd","type":"tasks.update","payload":{"priority":"high","id":"7e95b399-2eb6-4dd7-bd4b-1ec551ccb9ad"}}',1798397878408,NULL,NULL,NULL,NULL,NULL,0,2);
INSERT INTO replica_outbox VALUES(4,'["{service}","{account}"]','{workspace}','16950ca7-be76-44f6-be7d-85dae1c56449','{"mutationId":"16950ca7-be76-44f6-be7d-85dae1c56449","type":"projects.create","payload":{"id":"67a85bbe-cbc9-40cd-8765-f84bc048a341","name":"Mei''s Project"}}',1798397878427,NULL,NULL,NULL,NULL,NULL,0,2);
INSERT INTO replica_outbox VALUES(5,'["{service}","{account}"]','{workspace}','03f14b40-8618-4791-ae33-d501f21b391b','{"mutationId":"03f14b40-8618-4791-ae33-d501f21b391b","type":"documents.create","payload":{"id":"01a2b8dd-e0ab-7620-9a55-742b25642f87","title":"Mei''s Document","sortKey":"aVNB"}}',1798397878444,NULL,NULL,NULL,NULL,NULL,0,2);
CREATE TABLE replica_snapshot_staging (
          scope_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          number INTEGER,
          data TEXT NOT NULL,
          PRIMARY KEY (scope_id, workspace_id, collection, id),
          FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
            ON DELETE CASCADE
        );
CREATE TABLE replica_contract (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL
        );
INSERT INTO replica_contract VALUES(1,2);
CREATE INDEX replica_entity_number
          ON replica_entities(scope_id, workspace_id, collection, number);
CREATE INDEX replica_outbox_pending ON replica_outbox(scope_id, position)
          WHERE finished_at IS NULL;
COMMIT;
