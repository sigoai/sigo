//! The tables of this context in `bots.sqlite`.

use sigo_store::{Migration, SchemaPlan};

pub fn schema_plan() -> SchemaPlan {
    SchemaPlan {
        namespace: "chat-apps",
        migrations: &[
            Migration {
                version: 1,
                name: "telegram_direct_chat",
                sql: include_str!("schema.sql"),
            },
            Migration {
                version: 2,
                name: "telegram_reply_parts",
                sql: include_str!("outbox.sql"),
            },
            Migration {
                version: 3,
                name: "telegram_decision_notices",
                sql: include_str!("notices.sql"),
            },
            Migration {
                version: 4,
                name: "telegram_connection_state",
                sql: include_str!("connection.sql"),
            },
            Migration {
                version: 5,
                name: "telegram_groups",
                sql: include_str!("groups.sql"),
            },
            Migration {
                version: 6,
                name: "telegram_group_recovery",
                sql: include_str!("group_recovery.sql"),
            },
            Migration {
                version: 7,
                name: "shared_core",
                sql: include_str!("shared_core.sql"),
            },
            Migration {
                version: 8,
                name: "inbox",
                sql: include_str!("inbox.sql"),
            },
            Migration {
                version: 9,
                name: "thread_people",
                sql: include_str!("thread_people.sql"),
            },
            Migration {
                version: 10,
                name: "pairing_guesses",
                sql: include_str!("pairing.sql"),
            },
            Migration {
                version: 11,
                name: "working_cards",
                sql: include_str!("working_cards.sql"),
            },
            Migration {
                version: 12,
                name: "last_used_chat",
                sql: include_str!("last_used_chat.sql"),
            },
            Migration {
                version: 13,
                name: "routine_reports",
                sql: include_str!("reports.sql"),
            },
            Migration {
                version: 14,
                name: "message_files",
                sql: include_str!("message_files.sql"),
            },
            Migration {
                version: 15,
                name: "direct_topics",
                sql: include_str!("topics.sql"),
            },
        ],
    }
}
