//! Upgrading a `bots.sqlite` from before the catalog of remote MCP servers (ADR-0110).

use rusqlite::{Connection, params};
use serde_json::json;
use sigo_connectors::ConnectorsServiceState;
use sigo_connectors::test_support::{FakeService, FakeSignIn, FakeTool, catalog_at};
use sigo_store::{SchemaPlan, SqliteStore, StoreConfig};

use crate::sign_in::sign_in_to;
use crate::support::{ENVIRONMENT, Fixture, StateDir, paste_token};

const CREDENTIAL: &str = "c2VhbGVkLXRva2Vu";
const FROZEN_TOOLS: &str = r#"[{"name":"search_docs","description":"Search","inputSchema":{"type":"object"},"schemaHash":"0123456789abcdef","effect":"read","enabled":true,"drifted":false}]"#;

/// A database as version 1 of the schema left it, with one connection of every kind.
fn database_before_the_catalog(dir: &StateDir) -> Connection {
    let latest = sigo_connectors::schema_plan();
    let plan = SchemaPlan {
        namespace: latest.namespace,
        migrations: &latest.migrations[..1],
    };
    SqliteStore::open(dir.database(), Some(&plan), StoreConfig::default())
        .unwrap()
        .close();
    let conn = Connection::open(dir.database()).unwrap();
    for (id, connector, kind, status, url) in [
        ("conn_gh", "github", "first_party", "active", None),
        ("conn_lin", "linear", "first_party", "reauth_required", None),
        ("conn_sen", "sentry", "first_party", "active", None),
        ("conn_old", "github", "first_party", "disconnected", None),
        ("conn_slk", "slack", "first_party", "active", None),
        (
            "conn_mcp",
            "mcp",
            "mcp",
            "active",
            Some("https://docs.example/mcp"),
        ),
    ] {
        conn.execute(
            "INSERT INTO conn_connections (
                id, environment_id, connector_id, kind, display_name, external_account_id,
                external_account_label, api_base_url, scopes_json, status, mcp_server_url,
                key_version, wrapped_dek, dek_iv, dek_tag, secret_ciphertext, secret_iv,
                secret_tag, authorized_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?1, ?1 || ':account', '@alice', 'https://api.example',
                       '[\"repo\"]', ?5, ?6, 1, ?7, ?7, ?7, ?7, ?7, ?7, 5, 5, 5)",
            params![id, ENVIRONMENT, connector, kind, status, url, CREDENTIAL],
        )
        .unwrap();
        for (bot, level) in [("bot_a", "read"), ("bot_b", "write"), ("bot_c", "off")] {
            conn.execute(
                "INSERT INTO conn_grants (bot_id, connection_id, level, own_write_auto, updated_at)
                 VALUES (?1, ?2, ?3, 0, 5)",
                params![bot, id, level],
            )
            .unwrap();
        }
    }
    conn.execute(
        "INSERT INTO conn_mcp_manifests VALUES (
            'conn_mcp', 'https://docs.example/mcp', 'Docs', 'v2:reviewed-by-the-owner', ?1, 0, 5,
            'owner', 5, 5)",
        params![FROZEN_TOOLS],
    )
    .unwrap();
    conn
}

/// The schema, the ledger and every row, as text.
fn dump(conn: &Connection) -> String {
    let rows = |sql: &str| -> Vec<String> {
        let mut statement = conn.prepare(sql).unwrap();
        let columns = statement.column_count();
        statement
            .query_map([], |row| {
                (0..columns)
                    .map(|index| row.get_ref(index).map(|value| format!("{value:?}")))
                    .collect::<Result<Vec<_>, _>>()
                    .map(|values| values.join("|"))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let mut out = rows("SELECT name, sql FROM sqlite_schema ORDER BY name");
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for table in tables {
        out.extend(rows(&format!("SELECT * FROM {table} ORDER BY 1")));
    }
    out.join("\n")
}

fn grants() -> Vec<(String, String)> {
    [("bot_a", "read"), ("bot_b", "write"), ("bot_c", "off")]
        .map(|(bot, level)| (bot.to_owned(), level.to_owned()))
        .to_vec()
}

#[tokio::test]
async fn services_wait_for_a_sign_in_with_their_grants_and_slack_is_gone() {
    let dir = StateDir::new();
    drop(database_before_the_catalog(&dir));
    let database = dir.database();
    let fixture = Fixture::open(dir, catalog_at(&[])).await.unwrap();

    let mut connections = fixture.list().await.connections;
    connections.sort_by(|a, b| a.id.cmp(&b.id));
    let summary: Vec<(&str, &str, &str, &str)> = connections
        .iter()
        .map(|c| (&*c.id, &*c.connector_id, &*c.kind, &*c.status))
        .collect();
    // The sample credential of the added server cannot be decrypted; its row is checked below.
    assert_eq!(
        summary,
        [
            ("conn_gh", "github", "catalog", "reauth_required"),
            ("conn_lin", "linear", "catalog", "reauth_required"),
            ("conn_mcp", "mcp", "owner_added", "reauth_required"),
            ("conn_sen", "sentry", "catalog", "reauth_required"),
        ]
    );
    for connection in &connections {
        // `read` left nothing to use of an added server.
        let expected = match connection.id.as_str() {
            "conn_mcp" => [("bot_a", "write"), ("bot_b", "write"), ("bot_c", "off")],
            _ => [("bot_a", "read"), ("bot_b", "write"), ("bot_c", "off")],
        }
        .map(|(bot, level)| (bot.to_owned(), level.to_owned()));
        assert_eq!(fixture.grants(&connection.id).await, expected);
        assert_eq!(connection.external_account_label, "@alice");
    }
    // What an older version left of a disconnected account goes, like the service that is gone.
    assert_eq!(fixture.grants("conn_old").await, []);
    assert_eq!(fixture.grants("conn_slk").await, []);
    let added = &connections[2];
    assert_eq!(
        added.server_url.as_deref(),
        Some("https://docs.example/mcp")
    );
    let manifest = added.mcp_manifest.as_ref().unwrap();
    assert_eq!(manifest.manifest_hash, "v2:reviewed-by-the-owner");
    assert_eq!(manifest.tools[0].name, "search_docs");
    assert!(manifest.tools[0].enabled);
    assert_eq!(manifest.tools[0].effect, "external_send");

    let conn = Connection::open(database).unwrap();
    let credentials: Vec<String> = conn
        .prepare(
            "SELECT id FROM conn_connections WHERE COALESCE(key_version, wrapped_dek, dek_iv,
                dek_tag, secret_ciphertext, secret_iv, secret_tag) IS NOT NULL",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(credentials, ["conn_mcp"]);
    let broken_references: i64 = conn
        .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(broken_references, 0);
}

#[tokio::test]
async fn an_upgraded_connection_is_signed_in_again_with_its_grants() {
    let service = FakeService::start(vec![FakeTool::read("list_issues", "SIGO-1")]).await;
    let dir = StateDir::new();
    drop(database_before_the_catalog(&dir));
    let fixture = Fixture::open(dir, catalog_at(&[("linear", &service)]))
        .await
        .unwrap();

    let mut request = paste_token("linear", "lin-token");
    request.bot_id = Some("bot_a".to_owned());
    request.reconnect_connection_id = Some("conn_lin".to_owned());
    let connection = fixture
        .connect_token(request)
        .await
        .unwrap()
        .connection
        .unwrap();
    assert_eq!(connection.id, "conn_lin");
    assert_eq!(connection.status, "active");
    // The service did not say whose account it is, so the name from before is not kept.
    assert_eq!(connection.external_account_label, "");
    assert_eq!(fixture.grants("conn_lin").await, grants());
}

/// It is signed in again in the browser. The account keeps the id that the REST API gave it.
#[tokio::test]
async fn an_upgraded_sentry_connection_reconnects_and_keeps_its_grants() {
    let whoami = json!({ "user": { "id": "1", "name": "Alice" } }).to_string();
    let service = FakeService::start(vec![FakeTool::read("whoami", whoami)]).await;
    service.offer_sign_in(FakeSignIn::registering());
    let dir = StateDir::new();
    let conn = database_before_the_catalog(&dir);
    conn.execute(
        "UPDATE conn_connections SET external_account_id = 'sentry:1' WHERE id = 'conn_sen'",
        [],
    )
    .unwrap();
    drop(conn);
    let fixture = Fixture::open(dir, catalog_at(&[("sentry", &service)]))
        .await
        .unwrap();

    let connection = sign_in_to(&fixture, &service, "sentry", Some("conn_sen")).await;
    assert_eq!(connection.id, "conn_sen");
    assert_eq!(connection.status, "active");
    assert_eq!(connection.external_account_id, "sentry:1");
    assert_eq!(connection.external_account_label, "Alice");
    assert_eq!(fixture.grants("conn_sen").await, grants());
}

#[tokio::test]
async fn an_upgrade_that_fails_halfway_changes_nothing() {
    let dir = StateDir::new();
    let conn = database_before_the_catalog(&dir);
    // Migration 4 creates an index with this name.
    conn.execute_batch("CREATE TABLE conn_grants_one_connection_idx (taken TEXT)")
        .unwrap();
    let before = dump(&conn);

    assert!(Fixture::open(dir, catalog_at(&[])).await.is_err());

    assert_eq!(dump(&conn), before);
}

/// A Bot that used two accounts of one service keeps the one the owner set last.
#[tokio::test]
async fn a_bot_with_two_connections_of_a_connector_keeps_one() {
    let dir = StateDir::new();
    let conn = database_before_the_catalog(&dir);
    conn.execute_batch(
        "UPDATE conn_connections SET status = 'active' WHERE id = 'conn_old';
         UPDATE conn_grants SET updated_at = 9 WHERE connection_id = 'conn_old' AND bot_id = 'bot_a'",
    )
    .unwrap();
    drop(conn);
    let fixture = Fixture::open(dir, catalog_at(&[])).await.unwrap();
    let level = async |connection: &str, bot: &str| {
        let grants = fixture.grants(connection).await;
        grants.into_iter().find(|grant| grant.0 == bot).unwrap().1
    };
    assert_eq!(level("conn_old", "bot_a").await, "read");
    assert_eq!(level("conn_gh", "bot_a").await, "off");
}

/// A bundle that an older computer wrote still brings the grants of a moved Bot.
#[test]
fn a_bot_moved_from_an_older_computer_waits_for_its_sign_ins() {
    let dir = StateDir::new();
    let sqlite = SqliteStore::open(
        dir.database(),
        Some(&sigo_connectors::schema_plan()),
        StoreConfig::default(),
    )
    .unwrap();
    let bundle = serde_json::json!([
        {
            "connectionId": "conn_1", "connectorId": "github", "kind": "first_party",
            "externalAccountId": "github:7", "externalAccountLabel": "@alice",
            "level": "write", "ownWriteAuto": true
        },
        {
            "connectionId": "conn_2", "connectorId": "slack", "kind": "first_party",
            "externalAccountId": "slack:T:U", "externalAccountLabel": "Acme",
            "level": "write", "ownWriteAuto": true
        },
        {
            "connectionId": "conn_3", "connectorId": "mcp", "kind": "mcp",
            "externalAccountId": "https://docs.example/mcp",
            "externalAccountLabel": "https://docs.example/mcp",
            "level": "read", "ownWriteAuto": false
        }
    ]);
    let grants: Vec<sigo_connectors::ConnectorMigrationGrant> =
        serde_json::from_value(bundle).unwrap();
    sqlite
        .write(move |conn| {
            ConnectorsServiceState::import_bot_grants(
                conn,
                &ENVIRONMENT.parse().unwrap(),
                &"bot_moved".parse().unwrap(),
                &grants,
                sigo_types::time::UnixMs(9),
            )
        })
        .unwrap();

    let rows: Vec<(String, String, Option<String>, String, String)> =
        Connection::open(dir.database())
            .unwrap()
            .prepare(
                "SELECT c.connector_id, c.kind, c.server_url, c.status, g.level
             FROM conn_connections c JOIN conn_grants g ON g.connection_id = c.id
             ORDER BY c.connector_id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
    let row = |connector: &str, kind: &str, url: Option<&str>| {
        (
            connector.to_owned(),
            kind.to_owned(),
            url.map(ToOwned::to_owned),
            "reauth_required".to_owned(),
            // What the Bot may do waits for the sign-in too. A server that was added has no `read`.
            "write".to_owned(),
        )
    };
    assert_eq!(
        rows,
        [
            row("github", "catalog", None),
            row("mcp", "owner_added", Some("https://docs.example/mcp")),
        ]
    );
}

/// A service without a way to say whose account a sign-in is leaves the account empty in a bundle.
#[test]
fn a_bundle_keeps_an_unknown_account_as_empty_text() {
    let bundle = json!({
        "connectionId": "conn_1", "connectorId": "cloudflare", "kind": "catalog",
        "externalAccountId": "", "externalAccountLabel": "", "level": "read",
    });
    let grant: sigo_connectors::ConnectorMigrationGrant =
        serde_json::from_value(bundle.clone()).unwrap();
    assert!(grant.external_account_id.is_none());
    assert_eq!(serde_json::to_value(&grant).unwrap(), bundle);
}
