//! Property tests for `sigo-access` (ADR-0085 P1 item 9).

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use rusqlite::{Connection, params};
use sigo_access::validate_device_label;
use sigo_types::test_support::PropTier;

fn arbitrary_text() -> impl Strategy<Value = String> {
    prop_oneof![
        4 => any::<String>(),
        4 => prop::collection::vec(
            prop_oneof![
                Just('\u{0007}'),
                Just('\n'),
                Just('\u{061c}'),
                Just('\u{180e}'),
                Just('\u{200b}'),
                Just('\u{202e}'),
                Just('\u{2066}'),
                Just('\u{feff}'),
                Just('\u{4e2d}'),
                any::<char>(),
            ],
            0..80,
        )
        .prop_map(|chars| chars.into_iter().collect()),
        2 => prop::collection::vec(
            prop_oneof![Just('\u{4e2d}'), Just('a'), Just('\u{1f600}'), Just('\u{202e}')],
            0..72,
        )
        .prop_map(|chars| chars.into_iter().collect()),
    ]
}

fn arbitrary_kind() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("phone".to_owned()),
        Just("tablet".to_owned()),
        Just("computer".to_owned()),
        Just("browser".to_owned()),
        Just("unknown".to_owned()),
        any::<String>(),
    ]
}

fn is_disallowed_label_char(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{00AD}'
                | '\u{061C}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FEFF}'
                | '\u{FFF9}'..='\u{FFFB}'
        )
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

    #[test]
    fn prop_validate_device_label_never_panics_and_respects_utf16_bidi_control_constraints(
        name in arbitrary_text(),
        kind in arbitrary_kind(),
    ) {
        let result = validate_device_label(&name, &kind);
        let trimmed = name.trim();
        let valid_kind = matches!(kind.as_str(), "phone" | "tablet" | "computer" | "browser");
        let should_accept = !trimmed.is_empty()
            && trimmed.encode_utf16().count() <= 64
            && valid_kind
            && !trimmed.chars().any(is_disallowed_label_char);
        prop_assert_eq!(result.is_some(), should_accept);
        if let Some(label) = result {
            prop_assert_eq!(label.name.as_str(), trimmed);
            prop_assert_eq!(label.kind.as_str(), kind.as_str());
            prop_assert!(label.name.encode_utf16().count() <= 64);
            prop_assert!(!label.name.chars().any(is_disallowed_label_char));
            prop_assert!(!label.name.chars().any(char::is_control));
        }
    }
}

fn sha256_hex(input: &str) -> String {
    use sha2::{Digest, Sha256};
    use std::fmt::Write as _;
    let digest = Sha256::digest(input.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn device_id(index: usize) -> String {
    format!("{:064x}", index + 1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CodeOutcome {
    Trusted,
    Invalid,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GrantOutcome {
    Trusted,
    Pending,
    Replayed,
    Revoked,
}

fn is_revoked(conn: &Connection, device: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM revoked_devices WHERE id = ?1",
        params![device],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn is_active_trusted(conn: &Connection, device: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM devices WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM revoked_devices WHERE id = ?1)",
        params![device],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn model_issue_code(conn: &Connection, code: &str, now: i64) {
    let expires_at = now + 5 * 60 * 1000;
    conn.execute(
        "INSERT INTO add_device_tickets (digest, expires_at, redeemed_at, device_id)
         VALUES (?1, ?2, NULL, NULL)",
        params![sha256_hex(code), expires_at],
    )
    .unwrap();
}

fn model_redeem_code(conn: &Connection, code: &str, device: &str, now: i64) -> CodeOutcome {
    let digest = sha256_hex(code);
    let valid: bool = conn
        .query_row(
            "SELECT 1 FROM add_device_tickets
             WHERE digest = ?1 AND redeemed_at IS NULL AND expires_at > ?2",
            params![digest, now],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !valid {
        return CodeOutcome::Invalid;
    }
    if is_revoked(conn, device) {
        return CodeOutcome::Revoked;
    }
    let updated = conn
        .execute(
            "UPDATE add_device_tickets SET redeemed_at = ?1, device_id = ?2
             WHERE digest = ?3 AND redeemed_at IS NULL AND expires_at > ?1",
            params![now, device, digest],
        )
        .unwrap();
    if updated != 1 {
        return CodeOutcome::Invalid;
    }
    let inserted = conn
        .execute(
            "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
             VALUES (?1, NULL, 'phone', 'ticket', ?2, 1)",
            params![device, now],
        )
        .unwrap();
    if inserted == 0 {
        conn.execute(
            "UPDATE devices SET confirmed = 1 WHERE id = ?1",
            params![device],
        )
        .unwrap();
    }
    conn.execute(
        "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
        params![device],
    )
    .unwrap();
    CodeOutcome::Trusted
}

fn model_set_policy(conn: &Connection, policy: &str) {
    conn.execute(
        "INSERT OR REPLACE INTO access_policy (singleton, policy) VALUES (1, ?1)",
        params![policy],
    )
    .unwrap();
}

fn model_redeem_grant(conn: &Connection, device: &str, jti: &str, now: i64) -> GrantOutcome {
    if is_revoked(conn, device) {
        return GrantOutcome::Revoked;
    }
    let used = conn
        .execute(
            "INSERT OR IGNORE INTO used_grants (jti, expires_at) VALUES (?1, ?2)",
            params![jti, now + 60_000],
        )
        .unwrap();
    if used != 1 {
        return GrantOutcome::Replayed;
    }
    let already_trusted: bool = conn
        .query_row(
            "SELECT 1 FROM devices WHERE id = ?1",
            params![device],
            |_| Ok(true),
        )
        .unwrap_or(false);
    let approve: bool = conn
        .query_row(
            "SELECT policy FROM access_policy WHERE singleton = 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .map_or(true, |policy| policy == "approve");
    if !already_trusted && approve {
        let expires_at = now + 10 * 60 * 1000;
        conn.execute(
            "INSERT OR REPLACE INTO pending_approvals
             (device_id, session_digest, name, kind, code, requested_at, expires_at, denied_at)
             VALUES (?1, ?2, 'Phone', 'phone', 'ABCD-2345', ?3, ?4, NULL)",
            params![device, sha256_hex(jti), now, expires_at],
        )
        .unwrap();
        GrantOutcome::Pending
    } else {
        conn.execute(
            "INSERT OR IGNORE INTO devices (id, name, kind, added_via, added_at, confirmed)
             VALUES (?1, 'Phone', 'phone', 'account', ?2, 0)",
            params![device, now],
        )
        .unwrap();
        GrantOutcome::Trusted
    }
}

fn model_approve(conn: &Connection, device: &str, now: i64) -> bool {
    let row: Option<(String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT session_digest, name, kind FROM pending_approvals
             WHERE device_id = ?1 AND denied_at IS NULL AND expires_at > ?2
               AND device_id NOT IN (SELECT id FROM devices)",
            params![device, now],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .ok();
    let Some((_digest, name, kind)) = row else {
        return false;
    };
    conn.execute(
        "INSERT INTO devices (id, name, kind, added_via, added_at, confirmed)
         VALUES (?1, ?2, ?3, 'account', ?4, 1)",
        params![device, name, kind, now],
    )
    .unwrap();
    true
}

fn model_deny(conn: &Connection, device: &str, now: i64) -> bool {
    let changes = conn
        .execute(
            "UPDATE pending_approvals SET denied_at = ?1
             WHERE device_id = ?2 AND denied_at IS NULL AND expires_at > ?1
               AND device_id NOT IN (SELECT id FROM devices)",
            params![now, device],
        )
        .unwrap();
    if changes == 1 {
        conn.execute(
            "INSERT OR REPLACE INTO revoked_devices (id, revoked_at) VALUES (?1, ?2)",
            params![device, now],
        )
        .unwrap();
        model_set_policy(conn, "approve");
        true
    } else {
        false
    }
}

fn model_revoke(conn: &Connection, device: &str, now: i64) {
    conn.execute(
        "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
        params![device],
    )
    .unwrap();
    conn.execute("DELETE FROM devices WHERE id = ?1", params![device])
        .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO revoked_devices (id, revoked_at) VALUES (?1, ?2)",
        params![device, now],
    )
    .unwrap();
    model_set_policy(conn, "approve");
}

fn model_restore(conn: &Connection, device: &str) {
    conn.execute("DELETE FROM revoked_devices WHERE id = ?1", params![device])
        .unwrap();
    conn.execute(
        "DELETE FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NOT NULL",
        params![device],
    )
    .unwrap();
}

proptest! {
    #![proptest_config(sigo_types::proptest_config!(PropTier::Sim))]

    #[test]
    fn sim_memory_sqlite_model_preserves_single_use_trust_and_revocation_invariants(
        actions in prop::collection::vec(any::<u8>(), 1..48),
    ) {
        let conn = Connection::open_in_memory().unwrap();
        let plan = sigo_access::schema_plan();
        conn.execute_batch(plan.migrations[0].sql).unwrap();
        conn.execute_batch(
            "ALTER TABLE devices ADD COLUMN name TEXT;
             ALTER TABLE devices ADD COLUMN kind TEXT;
             ALTER TABLE devices ADD COLUMN added_via TEXT NOT NULL DEFAULT 'invite';
             ALTER TABLE devices ADD COLUMN added_at INTEGER;
             ALTER TABLE devices ADD COLUMN last_active_at INTEGER;
             ALTER TABLE devices ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1;",
        )
        .unwrap();

        let mut now = 1_000_000i64;
        let mut codes: Vec<String> = Vec::new();
        let mut next_code = 0usize;
        let mut used_codes: HashMap<String, String> = HashMap::new();
        let mut accepted_grants: HashSet<String> = HashSet::new();
        let mut pending_revoked: HashSet<String> = HashSet::new();
        let mut grant_seq = 0usize;

        for action in actions {
            now += i64::from(action) * 2_000;
            match action % 14 {
                0 | 1 => {
                    let code = format!("code{next_code:0>39}");
                    next_code += 1;
                    model_issue_code(&conn, &code, now);
                    codes.push(code);
                }
                2 | 3 => {
                    if !codes.is_empty() {
                        let code = codes[usize::from(action) % codes.len()].clone();
                        let device = device_id(usize::from(action / 3) % 3);
                        let revoked = is_revoked(&conn, &device);
                        let outcome = model_redeem_code(&conn, &code, &device, now);
                        if let Some(first) = used_codes.get(&code) {
                            prop_assert_eq!(outcome, CodeOutcome::Invalid);
                            let stored: Option<String> = conn
                                .query_row(
                                    "SELECT device_id FROM add_device_tickets WHERE digest = ?1",
                                    params![sha256_hex(&code)],
                                    |row| row.get::<_, Option<String>>(0),
                                )
                                .ok()
                                .flatten();
                            prop_assert_eq!(stored.as_deref(), Some(first.as_str()));
                        } else if revoked {
                            prop_assert!(matches!(
                                outcome,
                                CodeOutcome::Revoked | CodeOutcome::Invalid
                            ));
                        } else if outcome == CodeOutcome::Trusted {
                            used_codes.insert(code.clone(), device);
                        }
                    }
                }
                4..=6 => {
                    let device = device_id(usize::from(action / 4) % 3);
                    let jti = format!("jti-{}", action % 5);
                    let revoked = is_revoked(&conn, &device);
                    let outcome = model_redeem_grant(&conn, &device, &jti, now);
                    if revoked {
                        prop_assert_eq!(outcome, GrantOutcome::Revoked);
                    } else if accepted_grants.contains(&jti) {
                        prop_assert_eq!(outcome, GrantOutcome::Replayed);
                    } else if outcome == GrantOutcome::Trusted || outcome == GrantOutcome::Pending {
                        prop_assert!(accepted_grants.insert(jti.clone()));
                    }
                }
                7 => {
                    let device = device_id(usize::from(action / 7) % 3);
                    if is_revoked(&conn, &device) {
                        prop_assert!(!model_approve(&conn, &device, now));
                    } else if model_approve(&conn, &device, now) {
                        prop_assert!(!is_revoked(&conn, &device));
                    }
                }
                8 => {
                    let device = device_id(usize::from(action / 8) % 3);
                    let denied = model_deny(&conn, &device, now);
                    if denied {
                        pending_revoked.insert(device.clone());
                        prop_assert!(is_revoked(&conn, &device));
                        prop_assert!(!model_approve(&conn, &device, now));
                    }
                }
                9 | 10 => {
                    let device = device_id(usize::from(action / 9) % 3);
                    model_revoke(&conn, &device, now);
                    pending_revoked.insert(device.clone());
                }
                11 => {
                    let device = device_id(usize::from(action / 11) % 3);
                    model_restore(&conn, &device);
                    pending_revoked.remove(&device);
                }
                12 => {
                    model_set_policy(
                        &conn,
                        if action % 2 == 0 { "approve" } else { "trust" },
                    );
                }
                _ => {
                    grant_seq += 1;
                    let device = device_id(usize::from(action / 13) % 3);
                    let jti = format!("jti-seq-{}", grant_seq % 4);
                    let revoked = is_revoked(&conn, &device);
                    let outcome = model_redeem_grant(&conn, &device, &jti, now);
                    if revoked {
                        prop_assert_eq!(outcome, GrantOutcome::Revoked);
                    } else if accepted_grants.contains(&jti) {
                        prop_assert_eq!(outcome, GrantOutcome::Replayed);
                    } else if outcome == GrantOutcome::Trusted || outcome == GrantOutcome::Pending {
                        prop_assert!(accepted_grants.insert(jti));
                    }
                }
            }

            for index in 0..3 {
                let device = device_id(index);
                let revoked = is_revoked(&conn, &device);
                let both: bool = conn
                    .query_row(
                        "SELECT 1 FROM devices d JOIN revoked_devices r ON r.id = d.id WHERE d.id = ?1",
                        params![device],
                        |_| Ok(true),
                    )
                    .unwrap_or(false);
                prop_assert!(!both, "device row and revocation marker must never coexist");
                if revoked {
                    prop_assert!(!is_active_trusted(&conn, &device));
                    let pending: i64 = conn
                        .query_row(
                            "SELECT COUNT(*) FROM pending_approvals WHERE device_id = ?1 AND denied_at IS NULL",
                            params![device],
                            |row| row.get(0),
                        )
                        .unwrap();
                    prop_assert_eq!(pending, 0);
                }
                if pending_revoked.contains(&device) && !revoked {
                    prop_assert!(!is_active_trusted(&conn, &device));
                }
            }
        }
    }
}
