use std::collections::HashMap;

use sigo_types::error::{DomainError, ErrorKind};
use sigo_types::id::{
    AccountId, BotId, ConnectionId, CoreId, DeviceId, DocumentId, EnvironmentId, IdError, PaneId,
    ProjectId, RoutineId, SkillId, SpaceId, TabId, TaskId, TerminalId, TerminalRef, TurnId,
    WorkspaceId,
};

/// Asserts the shared newtype contract and that each listed value is accepted or rejected.
macro_rules! check_id {
    ($ty:ident, accepts: [$($ok:expr),+ $(,)?], rejects: [$($bad:expr),* $(,)?]) => {{
        $(
            let raw: String = $ok.into();
            let id = $ty::try_from(raw.clone()).expect("valid id");
            assert_eq!(raw.parse::<$ty>().as_ref(), Ok(&id));
            assert_eq!(id.as_str(), raw);
            assert_eq!(id.to_string(), raw);
            assert_eq!(id.into_inner(), raw);
        )+
        let empty = $ty::try_from(String::new());
        assert_eq!(empty, Err(IdError::Empty { id_type: stringify!($ty) }));
        $(
            let raw: String = $bad.into();
            assert!(raw.parse::<$ty>().is_err(), "{} accepted {raw:?}", stringify!($ty));
            assert!($ty::try_from(raw).is_err());
        )*
    }};
}

#[test]
fn environment_ids_are_visible_ascii_up_to_255_bytes() {
    check_id!(EnvironmentId,
        accepts: ["env_1", "a".repeat(255)],
        rejects: ["a".repeat(256), "env 1", "env\n1", "\u{73af}\u{5883}"]);
}

#[test]
fn device_ids_are_64_lowercase_hex_digits() {
    check_id!(DeviceId,
        accepts: ["0123456789abcdef".repeat(4)],
        rejects: ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64),
            "\u{4e2d}".repeat(21) + "a"]);
}

#[test]
fn core_owned_and_account_ids_are_opaque_up_to_256_bytes() {
    macro_rules! opaque_256 {
        ($($ty:ident),+) => {$(
            // 85 three-byte CJK characters plus one ASCII byte is exactly 256 bytes.
            check_id!($ty,
                accepts: ["w1:p2", "a b/%.", "\u{7ec8}\u{7aef}", "\u{4e2d}".repeat(85) + "a"],
                rejects: ["a".repeat(257), "\u{4e2d}".repeat(86), "a\0b", "a\u{7f}", "a\u{85}b"]);
        )+};
    }
    opaque_256!(
        AccountId,
        CoreId,
        WorkspaceId,
        SpaceId,
        TabId,
        PaneId,
        TerminalId
    );
}

#[test]
fn work_item_ids_are_opaque_up_to_128_bytes() {
    macro_rules! opaque_128 {
        ($($ty:ident),+) => {$(
            check_id!($ty,
                accepts: ["task_1", "\u{4efb}\u{52a1}", "a".repeat(128)],
                rejects: ["a".repeat(129), "\u{4e2d}".repeat(43), "a\tb"]);
        )+};
    }
    opaque_128!(TaskId, ProjectId, SkillId, TurnId, DocumentId);
}

#[test]
fn bot_and_routine_ids_are_2_to_64_character_slugs() {
    macro_rules! slug {
        ($($ty:ident),+) => {$(
            check_id!($ty,
                accepts: ["b1", "Bot_a-1", "a".repeat(64)],
                rejects: ["a", "a".repeat(65), "_bot", "-bot", "bot.1", "bot 1",
                    "\u{673a}\u{5668}\u{4eba}"]);
        )+};
    }
    slug!(BotId, RoutineId);
}

#[test]
fn connection_ids_are_ascii_tokens_up_to_128_bytes() {
    check_id!(ConnectionId,
        accepts: ["c", ".conn_1-a", "a".repeat(128)],
        rejects: ["a".repeat(129), "a/b", "a b", "\u{8fde}\u{63a5}"]);
}

#[test]
fn ids_borrow_as_str_for_map_lookups() {
    let mut names = HashMap::new();
    names.insert("core-1".parse::<CoreId>().unwrap(), "local");
    assert_eq!(names.get("core-1"), Some(&"local"));
}

#[test]
fn terminal_ref_distinguishes_the_same_terminal_id_on_two_cores() {
    let on = |core: &str| TerminalRef {
        core_id: core.parse().unwrap(),
        terminal_id: "w1:p1".parse().unwrap(),
    };
    assert_eq!(on("a"), on("a"));
    assert_ne!(on("a"), on("b"));
}

#[test]
fn id_errors_project_to_invalid_request_without_echoing_the_value() {
    let err = "secret value\n".parse::<BotId>().unwrap_err();
    let domain = DomainError::from(err);
    assert_eq!(domain.kind, ErrorKind::InvalidArgument);
    assert_eq!(domain.code, "invalid_request");
    assert!(domain.message.contains("BotId"));
    assert!(!domain.message.contains("secret"));
}

#[test]
fn serde_uses_plain_strings_and_validates_on_input() {
    let id: BotId = serde_json::from_str("\"bot_1\"").unwrap();
    assert_eq!(serde_json::to_string(&id).unwrap(), "\"bot_1\"");
    assert!(serde_json::from_str::<BotId>("\"\"").is_err());

    let json = r#"{"coreId":"local","terminalId":"w1:p1"}"#;
    let reference: TerminalRef = serde_json::from_str(json).unwrap();
    assert_eq!(serde_json::to_string(&reference).unwrap(), json);
}
