use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use sigo_environment_store::{
    ENVIRONMENT_DB_FILE, ENVIRONMENT_SCHEMA_PLAN, EndedLink, EnvironmentStore,
    EnvironmentStoreError, LinkEnd,
};
use sigo_service_client::signing::EnvironmentSigner;
use sigo_store::{SqliteStore, StoreConfig, ensure_private_dir};
use uuid::Uuid;

fn temp_state_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_dir(&dir).unwrap();
    dir
}

#[tokio::test]
async fn read_operations_on_fresh_state_dir_never_create_database() {
    let dir = temp_state_dir("sigo-hc-env-fresh");
    let store = EnvironmentStore::new(&dir);

    assert!(!store.db_path().exists());
    assert_eq!(store.read_environment_id().await.unwrap(), None);
    assert!(
        EnvironmentStoreError::MissingChannelKey
            .migration_drift()
            .is_none()
    );
    assert_eq!(store.read_relay_identity().await.unwrap(), None);
    assert_eq!(
        store.read_environment_public_key_b64u().await.unwrap(),
        None
    );
    assert_eq!(store.read_account_link().await.unwrap(), None);
    assert_eq!(store.read_active_account_link().await.unwrap(), None);
    assert_eq!(store.read_account_link_snapshot_fast(), Some(None));
    assert!(store.read_link_snapshot().await.unwrap().is_none());
    assert!(store.read_linked_signer().await.unwrap().is_none());
    assert_eq!(store.read_core_selection().await.unwrap(), None);
    assert!(!store.db_path().exists());

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn environment_id_adopts_local_environment_id_file_and_stays_stable() {
    let dir = temp_state_dir("sigo-hc-env-adopt");
    let seeded = Uuid::new_v4().to_string();
    fs::write(dir.join("local-environment-id"), format!("  {seeded}\n")).unwrap();

    let store = EnvironmentStore::new(&dir);
    let created = store.load_or_create_environment_id().await.unwrap();
    assert_eq!(created.as_str(), seeded);
    assert_eq!(
        store
            .read_environment_id()
            .await
            .unwrap()
            .as_ref()
            .map(sigo_types::id::EnvironmentId::as_str),
        Some(seeded.as_str())
    );

    // Subsequent calls return the persisted ID rather than generating a new one.
    assert_eq!(
        store
            .load_or_create_environment_id()
            .await
            .unwrap()
            .as_str(),
        seeded
    );

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn relay_identity_and_channel_keys_persist_and_rotate() {
    let dir = temp_state_dir("sigo-hc-env-keys");
    let store = EnvironmentStore::new(&dir);
    let env_id = store.load_or_create_environment_id().await.unwrap();

    let identity = store.load_or_create_relay_identity().await.unwrap();
    let again = store.load_or_create_relay_identity().await.unwrap();
    assert_eq!(identity.public_key_b64u(), again.public_key_b64u());
    assert_eq!(
        store
            .read_environment_public_key_b64u()
            .await
            .unwrap()
            .as_deref(),
        Some(identity.public_key_b64u())
    );

    let cert1 = store
        .load_or_create_channel_key_certificate(&env_id, &identity)
        .await
        .unwrap();
    let cert2 = store
        .load_or_create_channel_key_certificate(&env_id, &identity)
        .await
        .unwrap();
    assert_eq!(cert1.public_key, cert2.public_key);
    assert_eq!(cert1.not_after, cert2.not_after);

    let pair = store
        .load_or_rotate_channel_keys(&env_id, &identity)
        .await
        .unwrap();
    assert_eq!(pair.current.certificate.public_key, cert1.public_key);
    assert!(pair.previous.is_none());

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn account_link_save_cas_unlink_snapshot_and_fast_read_round_trip() {
    let dir = temp_state_dir("sigo-hc-env-link");
    let store = EnvironmentStore::new(&dir);
    let env_id = store.load_or_create_environment_id().await.unwrap();
    let signer = EnvironmentSigner::generate().unwrap();
    store.save_relay_identity(&signer).await.unwrap();

    store
        .save_account_link(
            "https://api.sigo.test",
            &"acct-1".parse().unwrap(),
            Some("  Ada Lovelace "),
        )
        .await
        .unwrap();

    let link = store.read_active_account_link().await.unwrap().unwrap();
    assert_eq!(link.service, "https://api.sigo.test");
    assert_eq!(link.account_id.as_str(), "acct-1");
    assert_eq!(link.account_name.as_deref(), Some("Ada Lovelace"));
    assert!(link.ended.is_none());

    let fast = store.read_account_link_snapshot_fast().unwrap().unwrap();
    assert_eq!(fast.service, link.service);
    assert_eq!(fast.account_id, link.account_id);
    assert_eq!(fast.linked_at, link.linked_at);

    let snap = store.read_link_snapshot().await.unwrap().unwrap();
    assert_eq!(snap.environment_id, env_id);
    assert_eq!(snap.service_origin, "https://api.sigo.test");
    assert!(snap.identity_pkcs8.is_some());

    let linked_signer = store.read_linked_signer().await.unwrap().unwrap();
    assert_eq!(linked_signer.environment_id, env_id);
    assert_eq!(
        linked_signer.signer.public_key_b64u(),
        signer.public_key_b64u()
    );

    // CAS unlink rejects stale linked_at and succeeds with matching linked_at.
    assert!(
        !store
            .mark_account_link_ended_cas(
                "https://api.sigo.test",
                &"acct-1".parse().unwrap(),
                link.linked_at - 1,
                EndedLink {
                    at: link.linked_at + 100,
                    reason: LinkEnd::Unlinked,
                },
            )
            .await
            .unwrap()
    );
    assert!(
        store
            .mark_account_link_ended_cas(
                "https://api.sigo.test",
                &"acct-1".parse().unwrap(),
                link.linked_at,
                EndedLink {
                    at: link.linked_at + 100,
                    reason: LinkEnd::Unlinked,
                },
            )
            .await
            .unwrap()
    );
    assert!(store.read_active_account_link().await.unwrap().is_none());
    assert!(store.read_linked_signer().await.unwrap().is_none());
    assert!(
        store
            .read_account_link()
            .await
            .unwrap()
            .unwrap()
            .ended
            .is_some()
    );

    // Re-linking advances linked_at monotonically and clears unlinked_at.
    store
        .save_account_link("https://api.sigo.test", &"acct-2".parse().unwrap(), None)
        .await
        .unwrap();
    let relinked = store.read_active_account_link().await.unwrap().unwrap();
    assert_eq!(relinked.account_id.as_str(), "acct-2");
    assert!(relinked.linked_at > link.linked_at);
    assert!(relinked.ended.is_none());

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn core_selection_and_account_link_lock_and_schema_plan_work() {
    let dir = temp_state_dir("sigo-hc-env-core");
    let store = EnvironmentStore::new(&dir);

    store
        .save_core_selection("/tmp/herdr-test.sock")
        .await
        .unwrap();
    assert_eq!(
        store.read_core_selection().await.unwrap().as_deref(),
        Some("/tmp/herdr-test.sock")
    );

    // Account link lock is mutually exclusive across handles.
    let lock = store
        .acquire_account_link_lock(Duration::from_secs(1))
        .await
        .unwrap();
    let contended = store
        .acquire_account_link_lock(Duration::from_millis(60))
        .await;
    assert!(matches!(
        contended,
        Err(EnvironmentStoreError::AcquireLock(_))
    ));
    drop(lock);
    let _reacquired = store
        .acquire_account_link_lock(Duration::from_secs(1))
        .await
        .unwrap();

    // Schema plan can also be opened and rehearsed cleanly via SqliteStore.
    let db_path = dir.join(ENVIRONMENT_DB_FILE);
    let sqlite = SqliteStore::open(
        &db_path,
        Some(&ENVIRONMENT_SCHEMA_PLAN),
        StoreConfig::default(),
    )
    .unwrap();
    sqlite.close();

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_computer_name_is_the_listed_one_only_while_linked_to_that_account() {
    let dir = temp_state_dir("sigo-hc-env-name");
    let store = EnvironmentStore::new(&dir);
    let default = store.computer_name().await;
    assert_ne!(default, "");
    store.load_or_create_environment_id().await.unwrap();

    store
        .save_account_link_at(
            "https://sigo.test",
            &"acct-1".parse().unwrap(),
            1,
            None,
            None,
        )
        .await
        .unwrap();
    assert_eq!(store.computer_name().await, default);
    store
        .save_listed_name("https://sigo.test", &"acct-1".parse().unwrap(), "Studio 2")
        .await
        .unwrap();
    assert_eq!(store.computer_name().await, "Studio 2");
    // It is on disk, so a restarted daemon has it before it reaches the Service.
    assert_eq!(
        EnvironmentStore::new(&dir).computer_name().await,
        "Studio 2"
    );

    store
        .save_account_link_at(
            "https://sigo.test",
            &"acct-2".parse().unwrap(),
            2,
            None,
            None,
        )
        .await
        .unwrap();
    assert_eq!(store.computer_name().await, default);
    store
        .save_account_link_at(
            "https://sigo.test",
            &"acct-1".parse().unwrap(),
            3,
            Some(4),
            None,
        )
        .await
        .unwrap();
    assert_eq!(store.computer_name().await, default);

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn corrupt_environment_database_reports_error_on_read() {
    let dir = temp_state_dir("sigo-hc-env-corrupt");
    fs::write(dir.join(ENVIRONMENT_DB_FILE), b"not-a-sqlite-database").unwrap();

    let store = EnvironmentStore::new(&dir);
    assert!(store.read_link_snapshot().await.is_err());

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_superseded_link_stays_superseded_until_the_computer_is_linked_again() {
    let dir = temp_state_dir("superseded");
    let store = EnvironmentStore::new(&dir);
    store.load_or_create_environment_id().await.unwrap();
    let state = async || {
        let row = store.read_account_link().await.unwrap().unwrap();
        let snapshot = store.read_link_snapshot().await.unwrap().unwrap();
        let fast = store.read_account_link_snapshot_fast().unwrap().unwrap();
        assert_eq!(row.ended, snapshot.ended);
        assert_eq!(row, fast);
        row.state()
    };
    let link = async |reason| {
        store
            .save_account_link("https://api.sigo.test", &"acct-1".parse().unwrap(), None)
            .await
            .unwrap();
        assert_eq!(state().await, "linked");
        let at = store.read_account_link().await.unwrap().unwrap().linked_at;
        assert!(
            store
                .mark_account_link_ended_cas(
                    "https://api.sigo.test",
                    &"acct-1".parse().unwrap(),
                    at,
                    EndedLink { at: at + 1, reason }
                )
                .await
                .unwrap()
        );
        assert!(store.read_active_account_link().await.unwrap().is_none());
    };
    link(LinkEnd::Superseded).await;
    assert_eq!(state().await, "superseded");
    link(LinkEnd::Unlinked).await;
    assert_eq!(state().await, "unlinked");
    let _ = fs::remove_dir_all(dir);
}

fn drift(dir: &std::path::Path) {
    rusqlite::Connection::open(dir.join(ENVIRONMENT_DB_FILE))
        .unwrap()
        .execute(
            "UPDATE schema_migrations SET checksum = 'other' WHERE version = 1",
            [],
        )
        .unwrap();
}

/// The identity and Account link of an unknown schema must not be guessed at.
#[tokio::test]
async fn a_drifted_store_answers_every_read_and_write_with_the_drift() {
    let dir = temp_state_dir("sigo-hc-env-drift");
    let store = EnvironmentStore::new(&dir);
    store.load_or_create_environment_id().await.unwrap();
    store
        .save_account_link("https://sigo.test", &"acct".parse().unwrap(), Some("Ada"))
        .await
        .unwrap();
    assert!(store.read_account_link().await.unwrap().is_some());
    drift(&dir);

    let errors = [
        store.read_environment_id().await.unwrap_err(),
        store.load_or_create_environment_id().await.unwrap_err(),
        store.read_account_link().await.unwrap_err(),
        store.read_link_snapshot().await.map(|_| ()).unwrap_err(),
        store.read_core_selection().await.unwrap_err(),
        store
            .save_core_selection("/tmp/other.sock")
            .await
            .unwrap_err(),
    ];
    for err in errors {
        assert_eq!(
            err.migration_drift().map(|drift| drift.namespace.as_str()),
            Some("environment")
        );
        let err = sigo_types::error::DomainError::from(err);
        assert_eq!(err.code.as_ref(), "store_migration_drift");
        assert_eq!(
            err.details.get("namespace").map(String::as_str),
            Some("environment")
        );
    }
    assert_eq!(store.read_account_link_snapshot_fast(), None);

    let _ = fs::remove_dir_all(&dir);
}

/// Terminal references carry this ID, so it must not change between two calls or two starts.
#[tokio::test]
async fn the_fallback_environment_id_of_an_unreadable_store_is_stable() {
    let dir = temp_state_dir("sigo-hc-env-fallback");
    let store = EnvironmentStore::new(&dir);
    store.load_or_create_environment_id().await.unwrap();
    drift(&dir);

    let fallback = store.fallback_environment_id().await;
    assert!(Uuid::parse_str(fallback.as_str()).is_ok());
    assert_eq!(store.fallback_environment_id().await, fallback);
    assert_eq!(
        EnvironmentStore::new(&dir).fallback_environment_id().await,
        fallback
    );

    // A new store after the recovery command keeps the ID that clients saw meanwhile.
    fs::remove_file(store.db_path()).unwrap();
    assert_eq!(
        store.load_or_create_environment_id().await.unwrap(),
        fallback
    );

    let _ = fs::remove_dir_all(&dir);
}
