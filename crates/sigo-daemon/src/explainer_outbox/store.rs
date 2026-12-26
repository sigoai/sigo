use sigo_types::id::{
    AccountId, CoreId, EnvironmentId, ExplainerConsentId, ExplainerId, ExplainerPublishId,
};
use std::path::Path;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_service_client::explainers::{ExplainerOrigin, ExplainerPublication, PublishExplainer};
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreConfig, StoreError};
use uuid::Uuid;

const MAX_OUTBOX_BYTES: i64 = 256 * 1024 * 1024;
pub(crate) const SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "explainer-outbox",
    migrations: &[Migration {
        version: 1,
        name: "create-publication-outbox",
        sql: "
            CREATE TABLE publication_consent (
                scope TEXT PRIMARY KEY,
                request TEXT NOT NULL,
                approved INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE queued_publications (
                seq INTEGER PRIMARY KEY,
                scope TEXT NOT NULL,
                id TEXT NOT NULL UNIQUE,
                payload TEXT NOT NULL,
                stage INTEGER NOT NULL DEFAULT 0,
                offered_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX queued_publications_scope ON queued_publications(scope, seq);
        ",
    }],
};

#[derive(Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Scope {
    pub service: String,
    pub account: AccountId,
    pub environment: EnvironmentId,
}

impl Scope {
    fn key(&self) -> Result<String, StoreError> {
        serialize(self)
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub(crate) struct Publication {
    pub explainer_id: Option<ExplainerId>,
    pub title: String,
    pub html: String,
    pub source_note: String,
    pub origin: Option<ExplainerOrigin>,
    pub file_key: Option<String>,
    #[serde(default)]
    pub pane_created_at: Option<u64>,
}

impl Publication {
    pub(crate) fn as_request<'a>(
        &'a self,
        publish_id: &'a ExplainerPublishId,
    ) -> PublishExplainer<'a> {
        PublishExplainer {
            publish_id: publish_id.as_str(),
            id: self.explainer_id.as_ref().map(ExplainerId::as_str),
            title: &self.title,
            html: &self.html,
            source_note: &self.source_note,
            origin: self.origin.as_ref(),
            file_key: self.file_key.as_deref(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SubmitOutcome {
    WaitingForOwner,
    Queued,
    AlreadyQueued,
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stage {
    Raw,
    Sealed,
}

pub(crate) struct Entry {
    pub id: ExplainerPublishId,
    pub input: Publication,
    pub stage: Stage,
}

pub(crate) struct Pending {
    pub id: ExplainerConsentId,
    pub title: String,
    pub terminal_core_id: Option<CoreId>,
    pub terminal_address: Option<String>,
}

#[derive(Clone)]
pub(crate) struct Outbox(SqliteStore);

impl Outbox {
    pub(crate) async fn close(&self) {
        self.0.clone().close_async().await;
    }

    pub(crate) async fn open(state_dir: &Path) -> Result<Self, StoreError> {
        let store = SqliteStore::open_async(
            state_dir.join("explainer-outbox.sqlite"),
            Some(&SCHEMA_PLAN),
            StoreConfig::default(),
        )
        .await?;
        store
            .write_async(|conn| {
                conn.execute_batch("PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;")?;
                Ok(())
            })
            .await?;
        Ok(Self(store))
    }

    pub(crate) async fn submit(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
        input: &Publication,
    ) -> Result<SubmitOutcome, StoreError> {
        let scope = scope.key()?;
        let id = id.to_string();
        let payload = serialize(input)?;
        self.0
            .write_async(move |conn| {
                let tx = conn.transaction()?;
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM queued_publications WHERE scope = ?1 AND id = ?2)",
                    params![scope, id],
                    |row| row.get(0),
                )?;
                if exists {
                    return Ok(SubmitOutcome::AlreadyQueued);
                }
                let used: i64 = tx.query_row(
                "SELECT COALESCE(SUM(length(CAST(payload AS BLOB))), 0) FROM queued_publications",
                [],
                |row| row.get(0),
            )?;
                if used.saturating_add(i64::try_from(payload.len()).unwrap_or(i64::MAX))
                    > MAX_OUTBOX_BYTES
                {
                    return Ok(SubmitOutcome::Full);
                }
                tx.execute(
                    "INSERT INTO queued_publications(scope, id, payload) VALUES (?1, ?2, ?3)",
                    params![scope, id, payload],
                )?;
                tx.execute(
                    "INSERT OR IGNORE INTO publication_consent(scope, request) VALUES (?1, ?2)",
                    params![scope, Uuid::new_v4().to_string()],
                )?;
                let approved: bool = tx.query_row(
                    "SELECT approved FROM publication_consent WHERE scope = ?",
                    [&scope],
                    |row| row.get(0),
                )?;
                tx.commit()?;
                Ok(if approved {
                    SubmitOutcome::Queued
                } else {
                    SubmitOutcome::WaitingForOwner
                })
            })
            .await
    }

    pub(crate) async fn pending(&self, scope: &Scope) -> Result<Option<Pending>, StoreError> {
        let scope = scope.key()?;
        self.0
            .read_async(move |conn| {
                let pending = conn
                    .query_row(
                        "SELECT c.request, json_extract(q.payload, '$.title'),
                    json_extract(q.payload, '$.origin.terminal.coreId'),
                    json_extract(q.payload, '$.origin.terminal.address')
                 FROM publication_consent c JOIN queued_publications q USING (scope)
                 WHERE scope = ?1 AND approved = 0
                 ORDER BY seq LIMIT 1",
                        [scope],
                        |row| {
                            Ok(Pending {
                                id: sigo_store::row_id(row, 0)?,
                                title: row.get(1)?,
                                terminal_core_id: sigo_store::row_optional_id(row, 2)?,
                                terminal_address: row.get(3)?,
                            })
                        },
                    )
                    .optional()?;
                Ok(pending)
            })
            .await
    }

    pub(crate) async fn decide(
        &self,
        scope: &Scope,
        request: &ExplainerConsentId,
        approve: bool,
    ) -> Result<bool, StoreError> {
        let scope = scope.key()?;
        let request = request.to_string();
        self.0.write_async(move |conn| {
            let tx = conn.transaction()?;
            let rows = if approve {
                tx.execute(
                    "UPDATE publication_consent SET approved = 1 WHERE scope = ?1 AND request = ?2 AND approved = 0",
                    params![scope, request],
                )?
            } else {
                let rows = tx.execute(
                    "DELETE FROM publication_consent WHERE scope = ?1 AND request = ?2 AND approved = 0",
                    params![scope, request],
                )?;
                if rows != 0 {
                    tx.execute("DELETE FROM queued_publications WHERE scope = ?", [scope])?;
                }
                rows
            };
            tx.commit()?;
            Ok(rows != 0)
        }).await
    }

    pub(crate) async fn next(
        &self,
        scope: &Scope,
        now_ms: i64,
    ) -> Result<Option<Entry>, StoreError> {
        let scope = scope.key()?;
        self.0
            .read_async(move |conn| {
                let row: Option<(ExplainerPublishId, String, i32, i64)> = conn
                    .query_row(
                        "SELECT q.id, q.payload, q.stage, q.offered_at FROM queued_publications q
                 JOIN publication_consent c USING (scope)
                 WHERE q.scope = ?1 AND c.approved = 1 AND q.stage < 2 ORDER BY q.seq LIMIT 1",
                        [scope],
                        |row| {
                            Ok((
                                sigo_store::row_id(row, 0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                            ))
                        },
                    )
                    .optional()?;
                let Some((id, payload, stage, _)) = row.filter(|row| row.3 <= now_ms) else {
                    return Ok(None);
                };
                Ok(Some(Entry {
                    id,
                    input: deserialize(&payload)?,
                    stage: if stage == 0 {
                        Stage::Raw
                    } else {
                        Stage::Sealed
                    },
                }))
            })
            .await
    }

    /// Earliest `offered_at` among approved, unfinished queued entries for `scope`.
    ///
    /// Returns `None` when there is no approved work, so the runner parks without a timer.
    pub(crate) async fn next_due_ms(&self, scope: &Scope) -> Result<Option<i64>, StoreError> {
        let scope = scope.key()?;
        self.0
            .read_async(move |conn| {
                let next = conn.query_row(
                    "SELECT MIN(q.offered_at) FROM queued_publications q
                 JOIN publication_consent c USING (scope)
                 WHERE q.scope = ?1 AND c.approved = 1 AND q.stage < 2",
                    [scope],
                    |row| row.get::<_, Option<i64>>(0),
                )?;
                Ok(next)
            })
            .await
    }

    pub(crate) async fn seal(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
        html: &str,
    ) -> Result<bool, StoreError> {
        let scope = scope.key()?;
        let id = id.to_string();
        let html = html.to_owned();
        self.0
            .write_async(move |conn| {
                Ok(conn.execute(
                "UPDATE queued_publications SET payload = json_set(payload, '$.html', ?1), stage = 1
                 WHERE scope = ?2 AND id = ?3 AND stage = 0",
                params![html, scope, id],
            )? == 1)
            })
            .await
    }

    pub(crate) async fn defer(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
        until_ms: i64,
    ) -> Result<(), StoreError> {
        let scope = scope.key()?;
        let id = id.to_string();
        self.0
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE queued_publications SET offered_at = ?1 WHERE scope = ?2 AND id = ?3",
                    params![until_ms, scope, id],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn complete(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
        _receipt: &ExplainerPublication,
    ) -> Result<(), StoreError> {
        self.remove(scope, id).await
    }

    pub(crate) async fn fail(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
    ) -> Result<(), StoreError> {
        let scope = scope.key()?;
        let id = id.to_string();
        self.0
            .write_async(move |conn| {
                conn.execute(
                    "UPDATE queued_publications SET stage = 2 WHERE scope = ?1 AND id = ?2",
                    params![scope, id],
                )?;
                Ok(())
            })
            .await
    }

    pub(crate) async fn remove(
        &self,
        scope: &Scope,
        id: &ExplainerPublishId,
    ) -> Result<(), StoreError> {
        let scope = scope.key()?;
        let id = id.to_string();
        self.0
            .write_async(move |conn| {
                conn.execute(
                    "DELETE FROM queued_publications WHERE scope = ?1 AND id = ?2",
                    params![scope, id],
                )?;
                Ok(())
            })
            .await
    }
}

fn serialize(value: &impl Serialize) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|error| std::io::Error::other(error).into())
}

fn deserialize(value: &str) -> Result<Publication, StoreError> {
    serde_json::from_str(value).map_err(|error| std::io::Error::other(error).into())
}

#[cfg(test)]
mod tests {
    use super::{ExplainerPublication, Outbox, Publication, Scope, Stage, SubmitOutcome, Uuid};

    #[tokio::test]
    async fn keeps_a_sealed_intent_across_restart_until_a_receipt_arrives() {
        let dir = std::env::temp_dir().join(format!("sigo-explainer-test-{}", Uuid::new_v4()));
        let scope = Scope {
            service: "https://service.example".into(),
            account: "account-1".parse().unwrap(),
            environment: "computer-1".parse().unwrap(),
        };
        let first = Uuid::new_v4().to_string().parse().unwrap();
        let second = Uuid::new_v4().to_string().parse().unwrap();
        let input = Publication {
            html: "<h1>私有</h1>".into(),
            title: "Example".into(),
            source_note: "Public interface fixture.".into(),
            ..Default::default()
        };

        let store = Outbox::open(&dir).await.unwrap();
        assert_eq!(
            store.submit(&scope, &first, &input).await.unwrap(),
            SubmitOutcome::WaitingForOwner
        );
        assert_eq!(
            store.submit(&scope, &second, &input).await.unwrap(),
            SubmitOutcome::WaitingForOwner
        );
        assert!(store.next(&scope, 100).await.unwrap().is_none());
        let request = store.pending(&scope).await.unwrap().unwrap();
        let different = Scope {
            account: "different-account".parse().unwrap(),
            ..scope.clone()
        };
        assert!(!store.decide(&different, &request.id, true).await.unwrap());
        assert!(store.decide(&scope, &request.id, true).await.unwrap());
        let current = store.next(&scope, 100).await.unwrap().unwrap();
        assert_eq!(current.id, first);
        assert_eq!(current.stage, Stage::Raw);
        store.seal(&scope, &first, "<h1>Sealed</h1>").await.unwrap();
        store.defer(&scope, &first, 150).await.unwrap();
        drop(store);

        let store = Outbox::open(&dir).await.unwrap();
        let replacement = Publication {
            html: "<h1>Do not replace the saved revision</h1>".into(),
            ..input.clone()
        };
        assert_eq!(
            store.submit(&scope, &first, &replacement).await.unwrap(),
            SubmitOutcome::AlreadyQueued
        );
        assert!(store.next(&scope, 149).await.unwrap().is_none());
        let replay = store.next(&scope, 150).await.unwrap().unwrap();
        assert_eq!(replay.id, first);
        assert_eq!(replay.stage, Stage::Sealed);
        assert_eq!(replay.input.html, "<h1>Sealed</h1>");
        assert_eq!(replay.input.title, input.title);
        assert_eq!(replay.input.source_note, input.source_note);
        assert!(store.pending(&scope).await.unwrap().is_none());
        assert!(!store.decide(&scope, &request.id, false).await.unwrap());

        let receipt = ExplainerPublication {
            id: Uuid::new_v4().to_string(),
            version: 1,
            thumbnail: None,
            warning: None,
        };
        store.complete(&scope, &first, &receipt).await.unwrap();
        assert_eq!(store.next(&scope, 150).await.unwrap().unwrap().id, second);
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn next_due_ms_tracks_only_approved_unfinished_entries() {
        let dir = std::env::temp_dir().join(format!("sigo-outbox-due-{}", Uuid::new_v4()));
        let scope = Scope {
            service: "https://service.example".into(),
            account: "account-1".parse().unwrap(),
            environment: "computer-1".parse().unwrap(),
        };
        let input = Publication {
            html: "<p>Due fixture</p>".into(),
            title: "Due".into(),
            source_note: "Fixture.".into(),
            ..Default::default()
        };
        let store = Outbox::open(&dir).await.unwrap();
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), None);
        let first = Uuid::new_v4().to_string().parse().unwrap();
        let second = Uuid::new_v4().to_string().parse().unwrap();
        assert_eq!(
            store.submit(&scope, &first, &input).await.unwrap(),
            SubmitOutcome::WaitingForOwner
        );
        // Waiting for owner consent: no timer until the owner decides.
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), None);
        let request = store.pending(&scope).await.unwrap().unwrap();
        assert!(store.decide(&scope, &request.id, true).await.unwrap());
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), Some(0));
        store.defer(&scope, &first, 900).await.unwrap();
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), Some(900));
        assert_eq!(
            store.submit(&scope, &second, &input).await.unwrap(),
            SubmitOutcome::Queued
        );
        store.defer(&scope, &second, 400).await.unwrap();
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), Some(400));
        // Failed entries are terminal and must not arm a timer.
        store.fail(&scope, &second).await.unwrap();
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), Some(900));
        store.remove(&scope, &first).await.unwrap();
        assert_eq!(store.next_due_ms(&scope).await.unwrap(), None);
        store.close().await;
        std::fs::remove_dir_all(dir).unwrap();
    }
}
