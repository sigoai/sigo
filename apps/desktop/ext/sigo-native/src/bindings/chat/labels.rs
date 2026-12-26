//! Translate the numeric Chat wire discriminants once, before publishing a snapshot.
//! Unknown values retain the protocol's unspecified state.

use nsh_core::prelude::PropEnum;
use serde::Deserialize;

macro_rules! chat_label {
    ($name:ident { $($number:literal => $variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, PropEnum)]
        #[serde(from = "i32")]
        pub enum $name {
            #[default]
            Unspecified,
            $($variant),+
        }

        impl From<i32> for $name {
            fn from(value: i32) -> Self {
                match value {
                    $($number => Self::$variant,)+
                    _ => Self::Unspecified,
                }
            }
        }
    }
}

chat_label!(ChatLineKind {
    1 => Plain,
    2 => Added,
    3 => Removed,
    4 => Head,
    5 => Quiet,
});
chat_label!(ChatStepKind {
    1 => Command,
    2 => File,
    3 => Edit,
    4 => Search,
    5 => Thinking,
    6 => Question,
    7 => Agent,
    8 => Other,
});
chat_label!(ChatWorkState {
    1 => Running,
    2 => Done,
    3 => Failed,
    4 => Stopped,
});
chat_label!(ChatNoticeTone {
    1 => Plain,
    2 => Failed,
    3 => Divider,
});
chat_label!(ChatRefusalCode {
    1 => Stale,
    2 => Draft,
    3 => Forbidden,
    4 => Busy,
    5 => NotSent,
    6 => NotConfirmed,
});
chat_label!(ChatCommandKind {
    1 => Command,
    2 => Skill,
});
chat_label!(ChatCommandSource {
    1 => Project,
    2 => Builtin,
    3 => Personal,
    4 => Plugin,
    5 => System,
});
chat_label!(ChatCommandsProblemReason {
    1 => Failed,
    2 => Unsupported,
});
