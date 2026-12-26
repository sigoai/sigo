use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension as _, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sigo_service_client::explainer_delivery::{
    FollowUpClaim, FollowUpOutcome, FollowUpResponder, FollowUpTerminal,
};
use sigo_service_client::explainers::{ExplainerPublication, PublishExplainer};

use super::proof::digest;
use crate::relay_link::{LinkedEnvironmentSnapshot, read_environment_snapshot};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Provenance {
    pub repo: PathBuf,
    pub commit: String,
    pub agent: String,
    pub core: String,
    #[serde(default)]
    pub terminal_address: Option<String>,
    #[serde(default)]
    pub pane_created_at: Option<u64>,
    #[serde(default)]
    pub conversation_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Attempt {
    pub claim: FollowUpClaim,
    pub phase: Phase,
    pub core_id: Option<String>,
    pub pane_created_at: Option<u64>,
    pub terminal: Option<FollowUpTerminal>,
    pub outcome: Option<FollowUpOutcome>,
    pub reported: bool,
    #[serde(default)]
    pub bundle_cleaned: bool,
    #[serde(default)]
    pub responder: Option<FollowUpResponder>,
    #[serde(default)]
    pub original_conversation_id: Option<String>,
    #[serde(default)]
    pub original_agent: Option<String>,
    #[serde(default)]
    pub wait_started_ms: Option<u64>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub source: Option<Provenance>,
    #[serde(flatten)]
    pub kind: FollowUpKind,
}

/// What the owner asked the follow-up agent to do; it decides the agent prompt.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(from = "FollowUpKindFlags", into = "FollowUpKindFlags")]
pub(super) enum FollowUpKind {
    #[default]
    Question,
    /// A question that quotes untrusted third-party comments.
    QuotedQuestion,
    /// Check the Explainer against the current repository code (quotes do not change the prompt).
    CodeCheck,
}

/// Ledger JSON shape of [`FollowUpKind`], kept so rows written before the enum still parse (P4).
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
struct FollowUpKindFlags {
    #[serde(default)]
    is_code_check: bool,
    #[serde(default)]
    has_comment_quotes: bool,
}

impl From<FollowUpKindFlags> for FollowUpKind {
    fn from(flags: FollowUpKindFlags) -> Self {
        match (flags.is_code_check, flags.has_comment_quotes) {
            (true, _) => Self::CodeCheck,
            (false, true) => Self::QuotedQuestion,
            (false, false) => Self::Question,
        }
    }
}

impl From<FollowUpKind> for FollowUpKindFlags {
    fn from(kind: FollowUpKind) -> Self {
        Self {
            is_code_check: kind == FollowUpKind::CodeCheck,
            has_comment_quotes: kind == FollowUpKind::QuotedQuestion,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) enum Phase {
    Reserved,
    WaitingForOriginal,
    SendingToOriginal,
    LaunchIntent,
    Active,
    Settled,
}

pub(super) fn directory(state: &Path) -> io::Result<PathBuf> {
    let dir = state.join("explainer-follow-ups");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt as _, MetadataExt as _};
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        if let Err(error) = builder.create(&dir)
            && error.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(error);
        }
        let metadata = fs::symlink_metadata(&dir)?;
        let effective_uid = sigo_platform::host::effective_user_id();
        if !metadata.is_dir() || metadata.mode() & 0o077 != 0 || metadata.uid() != effective_uid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Unsafe follow-up directory",
            ));
        }
    }
    Ok(dir)
}

pub(super) fn scope(link: &LinkedEnvironmentSnapshot) -> String {
    serde_json::json!([
        link.service_origin,
        link.account_id,
        link.environment_id,
        link.linked_at
    ])
    .to_string()
}

pub(super) fn open(state: &Path) -> io::Result<Connection> {
    let path = directory(state)?.join("ledger.sqlite");
    let connection = Connection::open(path).map_err(io::Error::other)?;
    connection
        .busy_timeout(Duration::from_secs(2))
        .map_err(io::Error::other)?;
    connection
        .execute_batch(
            "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         CREATE TABLE IF NOT EXISTS follow_up_provenance (
           scope TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
           html TEXT NOT NULL, note TEXT NOT NULL, data TEXT NOT NULL,
           PRIMARY KEY (scope, id, version)
         );
         CREATE TABLE IF NOT EXISTS follow_up_attempts (
           scope TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL,
           PRIMARY KEY (scope, id, revision),
           UNIQUE (id, revision)
         );
         CREATE INDEX IF NOT EXISTS follow_up_attempt_publish
           ON follow_up_attempts(scope, json_extract(data, '$.claim.attempt'));
         CREATE TABLE IF NOT EXISTS follow_up_revisions (
           scope TEXT NOT NULL, attempt TEXT NOT NULL, claim TEXT NOT NULL,
           version INTEGER NOT NULL, reported INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (scope, attempt)
         );
         CREATE TABLE IF NOT EXISTS follow_up_authorizations (
           scope TEXT NOT NULL,
           capability TEXT NOT NULL,
           device TEXT NOT NULL,
           intent_digest TEXT NOT NULL,
           repository_identity TEXT NOT NULL,
           commit_oid TEXT NOT NULL,
           agent TEXT NOT NULL,
           data TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           PRIMARY KEY (scope, capability)
         );",
        )
        .map_err(io::Error::other)?;
    Ok(connection)
}

/// Each operation opens and closes the ledger on the store worker. A reservation
/// or authorization consumes its capability in one transaction, even on cancellation.
async fn with_db<T: Send + 'static>(
    state: &Path,
    operation: impl FnOnce(&mut Connection) -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    let state = state.to_owned();
    sigo_store::run_sqlite_async(move || operation(&mut open(&state)?))
        .await
        .map_err(io::Error::other)?
}

pub(super) async fn provenance_async(
    state: &Path,
    scope: &str,
    id: &str,
    version: u64,
    html: &str,
    note: &str,
) -> io::Result<Option<Provenance>> {
    let scope = scope.to_owned();
    let id = id.to_owned();
    let html = html.to_owned();
    let note = note.to_owned();
    with_db(state, move |db| {
        provenance(db, &scope, &id, version, &html, &note)
    })
    .await
}

pub(super) async fn reserve_async(
    state: &Path,
    scope: &str,
    attempt: &Attempt,
) -> io::Result<bool> {
    let scope = scope.to_owned();
    let attempt = attempt.to_owned();
    with_db(state, move |db| reserve(db, &scope, &attempt)).await
}

pub(super) async fn save_async(
    state: &Path,
    scope: &str,
    prior: &Attempt,
    next: &Attempt,
) -> io::Result<bool> {
    let scope = scope.to_owned();
    let prior = prior.to_owned();
    let next = next.to_owned();
    with_db(state, move |db| save(db, &scope, &prior, &next)).await
}

pub(super) async fn outstanding_async(state: &Path, scope: &str) -> io::Result<Vec<Attempt>> {
    let scope = scope.to_owned();
    with_db(state, move |db| outstanding(db, &scope)).await
}

pub(super) async fn for_pane_async(
    state: &Path,
    scope: &str,
    core: &str,
    address: &str,
    created: u64,
) -> io::Result<Option<Attempt>> {
    let scope = scope.to_owned();
    let core = core.to_owned();
    let address = address.to_owned();
    with_db(state, move |db| {
        for_pane(db, &scope, &core, &address, created)
    })
    .await
}

pub(super) async fn revisions_async(
    state: &Path,
    scope: &str,
) -> io::Result<Vec<(FollowUpClaim, u32)>> {
    let scope = scope.to_owned();
    with_db(state, move |db| revisions(db, &scope)).await
}

pub(super) async fn revision_reported_async(
    state: &Path,
    scope: &str,
    attempt: &str,
) -> io::Result<()> {
    let scope = scope.to_owned();
    let attempt = attempt.to_owned();
    with_db(state, move |db| revision_reported(db, &scope, &attempt)).await
}

#[expect(
    clippy::too_many_arguments,
    reason = "matches the scoped ledger transaction"
)]
pub(super) async fn authorize_async(
    state: &Path,
    scope: &str,
    capability: &str,
    device: &str,
    intent_digest: &str,
    repository_identity: &str,
    commit_oid: &str,
    agent: &str,
    provenance: &Provenance,
) -> io::Result<()> {
    let scope = scope.to_owned();
    let capability = capability.to_owned();
    let device = device.to_owned();
    let intent_digest = intent_digest.to_owned();
    let repository_identity = repository_identity.to_owned();
    let commit_oid = commit_oid.to_owned();
    let agent = agent.to_owned();
    let provenance = provenance.to_owned();
    with_db(state, move |db| {
        authorize(
            db,
            &scope,
            &capability,
            &device,
            &intent_digest,
            &repository_identity,
            &commit_oid,
            &agent,
            &provenance,
        )
    })
    .await
}

#[expect(
    clippy::too_many_arguments,
    reason = "matches the scoped ledger transaction"
)]
pub(super) async fn consume_authorization_async(
    state: &Path,
    scope: &str,
    capability: &str,
    device: &str,
    intent_digest: &str,
    repository_identity: &str,
    commit_oid: &str,
    agent: &str,
) -> io::Result<Option<Provenance>> {
    let scope = scope.to_owned();
    let capability = capability.to_owned();
    let device = device.to_owned();
    let intent_digest = intent_digest.to_owned();
    let repository_identity = repository_identity.to_owned();
    let commit_oid = commit_oid.to_owned();
    let agent = agent.to_owned();
    with_db(state, move |db| {
        consume_authorization(
            db,
            &scope,
            &capability,
            &device,
            &intent_digest,
            &repository_identity,
            &commit_oid,
            &agent,
        )
    })
    .await
}

pub(crate) async fn record_publication(
    state_dir: &Path,
    service_origin: &str,
    account_id: &str,
    input: &PublishExplainer<'_>,
    receipt: &ExplainerPublication,
    pane_created_at: Option<u64>,
) -> io::Result<()> {
    let Some(link) = read_environment_snapshot(state_dir)
        .await
        .map_err(io::Error::other)?
    else {
        return Ok(());
    };
    if link.ended.is_some()
        || link.account_id != account_id
        || link.service_origin != service_origin
    {
        return Ok(());
    }
    let scope = scope(&link);
    let publish_id = input.publish_id.to_owned();
    let id = receipt.id.clone();
    let version = receipt.version;
    let html = digest(input.html);
    let note = digest(input.source_note);
    let origin = input.origin.cloned();
    with_db(state_dir, move |db| {
    record_revision(db, &scope, &publish_id, &id, version)?;
    let Some(origin) = origin else {
        return Ok(());
    };
    let (Some(environment), Some(repo), Some(conversation), Some(terminal)) = (
        &origin.environment_id,
        &origin.repository,
        &origin.conversation,
        &origin.terminal,
    ) else {
        return Ok(());
    };
    if link.environment_id != *environment
        || !matches!(conversation.agent.as_str(), "claude-code" | "codex")
    {
        return Ok(());
    }
    let repo_root = match fs::canonicalize(&repo.root) {
        Ok(path) if path.is_dir() => path,
        _ => return Ok(()),
    };
    let provenance = Provenance {
        repo: repo_root,
        commit: repo.commit.clone(),
        agent: conversation.agent.clone(),
        core: terminal.core_id.clone(),
        terminal_address: Some(terminal.address.clone()),
        pane_created_at,
        conversation_id: Some(conversation.id.clone()),
    };
    db.execute(
        "INSERT OR IGNORE INTO follow_up_provenance(scope, id, version, html, note, data) VALUES (?, ?, ?, ?, ?, ?)",
        params![scope, id, version, html, note, serde_json::to_string(&provenance)?],
    ).map_err(io::Error::other)?;
    Ok(())
}).await
}

pub(super) fn provenance(
    db: &Connection,
    scope: &str,
    id: &str,
    version: u64,
    html: &str,
    note: &str,
) -> io::Result<Option<Provenance>> {
    let version = i64::try_from(version).map_err(io::Error::other)?;
    let data: Option<String> = db.query_row(
        "SELECT data FROM follow_up_provenance WHERE scope = ? AND id = ? AND version = ? AND html = ? AND note = ?",
        params![scope, id, version, html, note], |row| row.get(0),
    ).optional().map_err(io::Error::other)?;
    data.map(|data| serde_json::from_str(&data).map_err(io::Error::other))
        .transpose()
}

pub(super) fn reserve(db: &Connection, scope: &str, attempt: &Attempt) -> io::Result<bool> {
    let revision = i64::try_from(attempt.claim.revision).map_err(io::Error::other)?;
    let rows = db.execute(
        "INSERT OR IGNORE INTO follow_up_attempts(scope, id, revision, data) VALUES (?, ?, ?, ?)",
        params![scope, attempt.claim.follow_up_id, revision, serde_json::to_string(attempt)?],
    ).map_err(io::Error::other)?;
    Ok(rows == 1)
}

pub(super) fn save(
    db: &Connection,
    scope: &str,
    prior: &Attempt,
    next: &Attempt,
) -> io::Result<bool> {
    let revision = i64::try_from(prior.claim.revision).map_err(io::Error::other)?;
    let rows = db.execute(
        "UPDATE follow_up_attempts SET data = ? WHERE scope = ? AND id = ? AND revision = ? AND data = ?",
        params![serde_json::to_string(next)?, scope, prior.claim.follow_up_id, revision, serde_json::to_string(prior)?],
    ).map_err(io::Error::other)?;
    Ok(rows == 1)
}

pub(super) fn outstanding(db: &Connection, scope: &str) -> io::Result<Vec<Attempt>> {
    let mut query = db
        .prepare(
            "SELECT data FROM follow_up_attempts WHERE scope = ? AND NOT (
          json_extract(data, '$.phase') = 'Settled' AND json_extract(data, '$.reported') = 1
          AND json_extract(data, '$.bundle_cleaned') = 1
         ) ORDER BY rowid",
        )
        .map_err(io::Error::other)?;
    let rows = query
        .query_map([scope], |row| row.get::<_, String>(0))
        .map_err(io::Error::other)?;
    rows.map(|row| {
        let data = row.map_err(io::Error::other)?;
        serde_json::from_str(&data).map_err(io::Error::other)
    })
    .collect()
}

pub(super) fn active_for_pane(
    db: &Connection,
    scope: &str,
    core: &str,
    address: &str,
    created: u64,
) -> io::Result<Option<Attempt>> {
    let created = i64::try_from(created).map_err(io::Error::other)?;
    let data: Option<String> = db
        .query_row(
            "SELECT data FROM follow_up_attempts WHERE scope = ?
          AND json_extract(data, '$.phase') IN ('Active', 'SendingToOriginal')
          AND json_extract(data, '$.terminal.coreId') = ?
          AND json_extract(data, '$.terminal.address') = ?
          AND json_extract(data, '$.pane_created_at') = ?
          ORDER BY rowid DESC LIMIT 1",
            params![scope, core, address, created],
            |row| row.get(0),
        )
        .optional()
        .map_err(io::Error::other)?;
    data.map(|value| serde_json::from_str(&value).map_err(io::Error::other))
        .transpose()
}

pub(super) fn for_pane(
    db: &Connection,
    scope: &str,
    core: &str,
    address: &str,
    created: u64,
) -> io::Result<Option<Attempt>> {
    if let Some(active) = active_for_pane(db, scope, core, address, created)? {
        return Ok(Some(active));
    }
    let created = i64::try_from(created).map_err(io::Error::other)?;
    let data: Option<String> = db
        .query_row(
            "SELECT data FROM follow_up_attempts WHERE scope = ?
          AND json_extract(data, '$.phase') != 'WaitingForOriginal'
          AND json_extract(data, '$.terminal.coreId') = ?
          AND json_extract(data, '$.terminal.address') = ?
          AND json_extract(data, '$.pane_created_at') = ?
          ORDER BY rowid DESC LIMIT 1",
            params![scope, core, address, created],
            |row| row.get(0),
        )
        .optional()
        .map_err(io::Error::other)?;
    data.map(|value| serde_json::from_str(&value).map_err(io::Error::other))
        .transpose()
}

fn record_revision(
    db: &Connection,
    scope: &str,
    publish_id: &str,
    id: &str,
    version: u32,
) -> io::Result<()> {
    let data: Option<String> = db.query_row(
        "SELECT data FROM follow_up_attempts WHERE scope = ? AND json_extract(data, '$.claim.attempt') = ?",
        params![scope, publish_id], |row| row.get(0),
    ).optional().map_err(io::Error::other)?;
    let Some(data) = data else { return Ok(()) };
    let attempt: Attempt = serde_json::from_str(&data)?;
    if attempt.claim.id != id {
        return Err(io::Error::other("Publication belongs to another Explainer"));
    }
    db.execute(
        "INSERT OR IGNORE INTO follow_up_revisions(scope, attempt, claim, version) VALUES (?, ?, ?, ?)",
        params![scope, publish_id, serde_json::to_string(&attempt.claim)?, version],
    ).map_err(io::Error::other)?;
    Ok(())
}

pub(super) fn revisions(db: &Connection, scope: &str) -> io::Result<Vec<(FollowUpClaim, u32)>> {
    let mut query = db.prepare(
        "SELECT claim, version FROM follow_up_revisions WHERE scope = ? AND reported = 0 ORDER BY rowid LIMIT 32",
    ).map_err(io::Error::other)?;
    let rows = query
        .query_map([scope], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
        })
        .map_err(io::Error::other)?;
    rows.map(|row| {
        let (claim, version) = row.map_err(io::Error::other)?;
        Ok((serde_json::from_str(&claim)?, version))
    })
    .collect()
}

pub(super) fn revision_reported(db: &Connection, scope: &str, attempt: &str) -> io::Result<()> {
    db.execute(
        "UPDATE follow_up_revisions SET reported = 1 WHERE scope = ? AND attempt = ?",
        params![scope, attempt],
    )
    .map_err(io::Error::other)?;
    Ok(())
}

const MAX_AUTHORIZATIONS: i64 = 256;

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(super) fn authorize(
    db: &mut Connection,
    scope: &str,
    capability: &str,
    device: &str,
    intent_digest: &str,
    repository_identity: &str,
    commit_oid: &str,
    agent: &str,
    provenance: &Provenance,
) -> io::Result<()> {
    let data = serde_json::to_string(provenance)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(io::Error::other)?;
    tx.execute(
        "INSERT INTO follow_up_authorizations (
           scope, capability, device, intent_digest, repository_identity, commit_oid, agent, data, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, unixepoch())",
        params![
            scope,
            capability,
            device,
            intent_digest,
            repository_identity,
            commit_oid,
            agent,
            data,
        ],
    )
    .map_err(io::Error::other)?;
    tx.execute(
        "DELETE FROM follow_up_authorizations WHERE scope = ?1 AND capability IN (
           SELECT capability FROM follow_up_authorizations
           WHERE scope = ?1
           ORDER BY created_at DESC, rowid DESC
           LIMIT -1 OFFSET ?2
         )",
        params![scope, MAX_AUTHORIZATIONS],
    )
    .map_err(io::Error::other)?;
    tx.commit().map_err(io::Error::other)
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
pub(super) fn consume_authorization(
    db: &mut Connection,
    scope: &str,
    capability: &str,
    device: &str,
    intent_digest: &str,
    repository_identity: &str,
    commit_oid: &str,
    agent: &str,
) -> io::Result<Option<Provenance>> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(io::Error::other)?;
    let data: Option<String> = tx
        .query_row(
            "SELECT data FROM follow_up_authorizations
             WHERE scope = ?1 AND capability = ?2 AND device = ?3
               AND intent_digest = ?4 AND repository_identity = ?5
               AND commit_oid = ?6 AND agent = ?7",
            params![
                scope,
                capability,
                device,
                intent_digest,
                repository_identity,
                commit_oid,
                agent,
            ],
            |row| row.get(0),
        )
        .optional()
        .map_err(io::Error::other)?;
    let Some(data) = data else {
        return Ok(None);
    };
    tx.execute(
        "DELETE FROM follow_up_authorizations WHERE scope = ?1 AND capability = ?2",
        params![scope, capability],
    )
    .map_err(io::Error::other)?;
    tx.commit().map_err(io::Error::other)?;
    serde_json::from_str(&data)
        .map(Some)
        .map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follow_up_kind_keeps_the_persisted_flag_shape() {
        let read =
            |json: serde_json::Value| -> FollowUpKind { serde_json::from_value(json).unwrap() };
        assert_eq!(read(serde_json::json!({})), FollowUpKind::Question);
        assert_eq!(
            read(serde_json::json!({ "is_code_check": false, "has_comment_quotes": true })),
            FollowUpKind::QuotedQuestion
        );
        assert_eq!(
            read(serde_json::json!({ "is_code_check": true, "has_comment_quotes": true })),
            FollowUpKind::CodeCheck
        );
        assert_eq!(
            serde_json::to_value(FollowUpKind::QuotedQuestion).unwrap(),
            serde_json::json!({ "is_code_check": false, "has_comment_quotes": true })
        );
        assert_eq!(
            serde_json::to_value(FollowUpKind::CodeCheck).unwrap(),
            serde_json::json!({ "is_code_check": true, "has_comment_quotes": false })
        );
    }

    #[test]
    fn reservation_survives_restart_and_answer_wins_stale_terminal_exit() {
        let state =
            std::env::temp_dir().join(format!("sigo-follow-up-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&state).unwrap();
        let scope = "linked-environment";
        let nonce = uuid::Uuid::new_v4().to_string();
        let mut attempt = Attempt {
            claim: FollowUpClaim {
                id: uuid::Uuid::new_v4().to_string(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: nonce.clone(),
            },
            phase: Phase::Reserved,
            core_id: None,
            pane_created_at: None,
            terminal: None,
            outcome: None,
            reported: false,
            bundle_cleaned: false,
            responder: None,
            original_conversation_id: None,
            original_agent: None,
            wait_started_ms: None,
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        {
            let db = open(&state).unwrap();
            assert!(reserve(&db, scope, &attempt).unwrap());
            let initial = attempt.clone();
            attempt.phase = Phase::LaunchIntent;
            assert!(save(&db, scope, &initial, &attempt).unwrap());
        }
        {
            let db = open(&state).unwrap();
            assert!(!reserve(&db, scope, &attempt).unwrap());
            assert!(!reserve(&db, "relinked-environment", &attempt).unwrap());
            let prior = outstanding(&db, scope).unwrap().pop().unwrap();
            assert_eq!(prior.phase, Phase::LaunchIntent);
            assert_eq!(prior.claim.attempt, nonce);

            let terminal = FollowUpTerminal {
                core_id: "local".into(),
                address: "t1".into(),
            };
            attempt.phase = Phase::Active;
            attempt.pane_created_at = Some(42);
            attempt.terminal = Some(terminal.clone());
            attempt.outcome = Some(FollowUpOutcome::Active {
                terminal,
                responder: Some(FollowUpResponder::NewAgent),
            });
            assert!(save(&db, scope, &prior, &attempt).unwrap());
            assert!(for_pane(&db, scope, "local", "t1", 41).unwrap().is_none());
            assert!(
                for_pane(&db, "another-account", "local", "t1", 42)
                    .unwrap()
                    .is_none()
            );
            let mut answered = for_pane(&db, scope, "local", "t1", 42).unwrap().unwrap();
            answered.phase = Phase::Settled;
            answered.outcome = Some(FollowUpOutcome::Answered {
                answer: "Explicit answer".into(),
                responder: Some(FollowUpResponder::NewAgent),
                checked: false,
                checked_commit: None,
            });
            assert!(save(&db, scope, &attempt, &answered).unwrap());
            assert!(!save(&db, scope, &attempt, &prior).unwrap());

            let receipt = ExplainerPublication {
                id: attempt.claim.id.clone(),
                version: 2,
                thumbnail: None,
                warning: None,
            };
            record_revision(&db, scope, &nonce, &receipt.id, receipt.version).unwrap();
            record_revision(&db, scope, &nonce, &receipt.id, receipt.version).unwrap();
            assert_eq!(revisions(&db, scope).unwrap(), vec![(attempt.claim, 2)]);
            revision_reported(&db, scope, &nonce).unwrap();
            assert_eq!(
                revisions(&db, scope).unwrap(),
                Vec::<(FollowUpClaim, u32)>::new()
            );
        }
        fs::remove_dir_all(state).unwrap();
    }
    #[tokio::test]
    async fn exit_without_an_answer_cleans_bundle_before_service_ack_and_only_new_revision_can_retry()
     {
        let state =
            std::env::temp_dir().join(format!("sigo-follow-up-exit-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&state).unwrap();
        let scope = "linked-environment";
        let terminal = FollowUpTerminal {
            core_id: "local".into(),
            address: "t1".into(),
        };
        let mut attempt = Attempt {
            claim: FollowUpClaim {
                id: uuid::Uuid::new_v4().to_string(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: uuid::Uuid::new_v4().to_string(),
            },
            phase: Phase::Active,
            core_id: Some(terminal.core_id.clone()),
            pane_created_at: Some(42),
            terminal: Some(terminal.clone()),
            outcome: Some(FollowUpOutcome::Active {
                terminal,
                responder: Some(FollowUpResponder::NewAgent),
            }),
            reported: false,
            bundle_cleaned: false,
            responder: Some(FollowUpResponder::NewAgent),
            original_conversation_id: None,
            original_agent: None,
            wait_started_ms: None,
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        let bundle = directory(&state)
            .unwrap()
            .join(format!("{}.json", attempt.claim.attempt));
        fs::write(&bundle, "{}").unwrap();
        assert!(reserve(&open(&state).unwrap(), scope, &attempt).unwrap());
        super::super::fail(
            &state,
            scope,
            &attempt,
            sigo_service_client::explainer_delivery::FollowUpFailure::AgentExited,
        )
        .await
        .unwrap();
        assert!(!bundle.exists());

        // Simulate daemon restart without any Service acknowledgment.
        let db = open(&state).unwrap();
        let failed = outstanding(&db, scope).unwrap().pop().unwrap();
        assert_eq!(failed.phase, Phase::Settled);
        assert!(failed.bundle_cleaned);
        assert!(!failed.reported);
        assert_eq!(
            failed.outcome,
            Some(FollowUpOutcome::Failed {
                failure: sigo_service_client::explainer_delivery::FollowUpFailure::AgentExited,
            })
        );
        assert!(!reserve(&db, scope, &attempt).unwrap());
        attempt.claim.revision += 1;
        attempt.claim.attempt = uuid::Uuid::new_v4().to_string();
        assert!(reserve(&db, scope, &attempt).unwrap());
        drop(db);
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn authorization_capability_persists_across_reopen_and_is_single_use_and_scoped() {
        let state =
            std::env::temp_dir().join(format!("sigo-follow-up-auth-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&state).unwrap();
        let scope = "linked-environment";
        let capability = uuid::Uuid::new_v4().to_string();
        let device = "device-a";
        let intent_digest = "digest-1";
        let repo_id = "a".repeat(64);
        let commit = "b".repeat(40);
        let provenance = Provenance {
            repo: PathBuf::from("/tmp/repo-b"),
            commit: commit.clone(),
            agent: "codex".into(),
            core: "core-b".into(),
            terminal_address: None,
            pane_created_at: None,
            conversation_id: None,
        };
        {
            let mut db = open(&state).unwrap();
            authorize(
                &mut db,
                scope,
                &capability,
                device,
                intent_digest,
                &repo_id,
                &commit,
                "codex",
                &provenance,
            )
            .unwrap();
        }
        {
            let mut db = open(&state).unwrap();
            // Mismatched scope, device, intent_digest, repository_identity, commit, or agent must fail without consuming.
            assert!(
                consume_authorization(
                    &mut db,
                    "other-scope",
                    &capability,
                    device,
                    intent_digest,
                    &repo_id,
                    &commit,
                    "codex",
                )
                .unwrap()
                .is_none()
            );
            assert!(
                consume_authorization(
                    &mut db,
                    scope,
                    &capability,
                    "device-b",
                    intent_digest,
                    &repo_id,
                    &commit,
                    "codex",
                )
                .unwrap()
                .is_none()
            );
            assert!(
                consume_authorization(
                    &mut db,
                    scope,
                    &capability,
                    device,
                    "digest-2",
                    &repo_id,
                    &commit,
                    "codex",
                )
                .unwrap()
                .is_none()
            );
            assert!(
                consume_authorization(
                    &mut db,
                    scope,
                    &capability,
                    device,
                    intent_digest,
                    &repo_id,
                    &commit,
                    "claude-code",
                )
                .unwrap()
                .is_none()
            );

            // Matching tuple succeeds and consumes the capability.
            let consumed = consume_authorization(
                &mut db,
                scope,
                &capability,
                device,
                intent_digest,
                &repo_id,
                &commit,
                "codex",
            )
            .unwrap()
            .unwrap();
            assert_eq!(consumed.repo, provenance.repo);
            assert_eq!(consumed.core, "core-b");

            // Second attempt is rejected (single-use).
            assert!(
                consume_authorization(
                    &mut db,
                    scope,
                    &capability,
                    device,
                    intent_digest,
                    &repo_id,
                    &commit,
                    "codex",
                )
                .unwrap()
                .is_none()
            );
        }
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn for_pane_resolves_latest_active_attempt_across_sequential_original_conversation_follow_ups()
    {
        let state =
            std::env::temp_dir().join(format!("sigo-follow-up-seq-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&state).unwrap();
        let scope = "linked-environment";
        let terminal = FollowUpTerminal {
            core_id: "local".into(),
            address: "t1".into(),
        };
        let first = Attempt {
            claim: FollowUpClaim {
                id: uuid::Uuid::new_v4().to_string(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: uuid::Uuid::new_v4().to_string(),
            },
            phase: Phase::Settled,
            core_id: Some("local".into()),
            pane_created_at: Some(99),
            terminal: Some(terminal.clone()),
            outcome: Some(FollowUpOutcome::Answered {
                answer: "First answer".into(),
                responder: Some(FollowUpResponder::OriginalConversation),
                checked: false,
                checked_commit: None,
            }),
            reported: true,
            bundle_cleaned: true,
            responder: Some(FollowUpResponder::OriginalConversation),
            original_conversation_id: Some("conv-1".into()),
            original_agent: Some("claude-code".into()),
            wait_started_ms: None,
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        let second = Attempt {
            claim: FollowUpClaim {
                id: first.claim.id.clone(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: uuid::Uuid::new_v4().to_string(),
            },
            phase: Phase::Active,
            core_id: Some("local".into()),
            pane_created_at: Some(99),
            terminal: Some(terminal.clone()),
            outcome: Some(FollowUpOutcome::Active {
                terminal,
                responder: Some(FollowUpResponder::OriginalConversation),
            }),
            reported: false,
            bundle_cleaned: false,
            responder: Some(FollowUpResponder::OriginalConversation),
            original_conversation_id: Some("conv-1".into()),
            original_agent: Some("claude-code".into()),
            wait_started_ms: None,
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        let db = open(&state).unwrap();
        assert!(reserve(&db, scope, &first).unwrap());
        assert!(reserve(&db, scope, &second).unwrap());
        let resolved = for_pane(&db, scope, "local", "t1", 99).unwrap().unwrap();
        assert_eq!(resolved.claim.follow_up_id, second.claim.follow_up_id);
        assert_eq!(resolved.phase, Phase::Active);
        drop(db);
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn waiting_for_original_and_failed_wait_never_shadow_prior_settled_or_normal_publish() {
        let state = std::env::temp_dir().join(format!(
            "sigo-follow-up-waiting-pane-test-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&state).unwrap();
        let scope = "linked-environment";
        let terminal = FollowUpTerminal {
            core_id: "local".into(),
            address: "t1".into(),
        };
        let settled_first = Attempt {
            claim: FollowUpClaim {
                id: uuid::Uuid::new_v4().to_string(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: uuid::Uuid::new_v4().to_string(),
            },
            phase: Phase::Settled,
            core_id: Some("local".into()),
            pane_created_at: Some(99),
            terminal: Some(terminal.clone()),
            outcome: Some(FollowUpOutcome::Answered {
                answer: "First answer".into(),
                responder: Some(FollowUpResponder::OriginalConversation),
                checked: false,
                checked_commit: None,
            }),
            reported: true,
            bundle_cleaned: true,
            responder: Some(FollowUpResponder::OriginalConversation),
            original_conversation_id: Some("conv-1".into()),
            original_agent: Some("claude-code".into()),
            wait_started_ms: None,
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        // Even if a legacy WaitingForOriginal row had terminal/pane_created_at populated, for_pane ignores it.
        let waiting_second = Attempt {
            claim: FollowUpClaim {
                id: settled_first.claim.id.clone(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: uuid::Uuid::new_v4().to_string(),
            },
            phase: Phase::WaitingForOriginal,
            core_id: Some("local".into()),
            pane_created_at: Some(99),
            terminal: Some(terminal),
            outcome: None,
            reported: false,
            bundle_cleaned: false,
            responder: None,
            original_conversation_id: Some("conv-1".into()),
            original_agent: Some("claude-code".into()),
            wait_started_ms: Some(1234),
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        // New WaitingForOriginal attempts leave terminal/pane_created_at unset, so failing them also never binds the pane.
        let failed_wait = Attempt {
            claim: FollowUpClaim {
                id: settled_first.claim.id.clone(),
                follow_up_id: uuid::Uuid::new_v4().to_string(),
                revision: 1,
                attempt: uuid::Uuid::new_v4().to_string(),
            },
            phase: Phase::Settled,
            core_id: Some("local".into()),
            pane_created_at: None,
            terminal: None,
            outcome: Some(FollowUpOutcome::Failed {
                failure: sigo_service_client::explainer_delivery::FollowUpFailure::UntrustedDevice,
            }),
            reported: true,
            bundle_cleaned: true,
            responder: None,
            original_conversation_id: Some("conv-1".into()),
            original_agent: Some("claude-code".into()),
            wait_started_ms: Some(1234),
            device_id: None,
            source: None,
            kind: FollowUpKind::Question,
        };
        let db = open(&state).unwrap();
        // Before any active follow-up, a waiting or failed-wait attempt never binds the pane (normal publish stays unblocked).
        assert!(reserve(&db, scope, &waiting_second).unwrap());
        assert!(reserve(&db, scope, &failed_wait).unwrap());
        assert!(for_pane(&db, scope, "local", "t1", 99).unwrap().is_none());

        // When follow-up #1 settled on the original pane and follow-up #2 is waiting, idempotent retry still resolves #1.
        assert!(reserve(&db, scope, &settled_first).unwrap());
        let resolved = for_pane(&db, scope, "local", "t1", 99).unwrap().unwrap();
        assert_eq!(
            resolved.claim.follow_up_id,
            settled_first.claim.follow_up_id
        );
        assert_eq!(resolved.phase, Phase::Settled);
        drop(db);
        fs::remove_dir_all(state).unwrap();
    }
}
