//! The one name that every device and the computer give a question read from a terminal's screen.

use sigo_protocol::conversations::v1::PermissionEntry;

/// Names a question by its content, so that an answer reaches only the question it was given for. Clients send the same
/// name in `ReplyInbox`: `promptIdentity` in `contexts/conversations/src/display/chat-permission.ts`. Both sides are
/// tested with `contexts/conversations/test/fixtures/question-names.json`.
#[must_use]
pub fn question_name(asked: &PermissionEntry) -> String {
    let lines = asked.command.as_ref().map(|command| {
        command
            .split('\n')
            .enumerate()
            .map(|(index, line)| format!("{}{line}", if index == 0 { "$ " } else { "  " }))
            .collect::<Vec<_>>()
    });
    let options: Vec<_> = asked
        .options
        .iter()
        .map(|option| (option.key.as_str(), option.text.as_str()))
        .chain(asked.escape.as_deref().map(|text| ("esc", text)))
        .map(|(key, text)| serde_json::json!({ "key": key, "text": text }))
        .collect();
    serde_json::json!([lines, asked.question, options, null]).to_string()
}

#[cfg(test)]
mod tests {
    use sigo_protocol::conversations::v1::PermissionOption;

    use super::*;

    #[test]
    fn a_question_has_the_name_that_clients_give_it() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../contexts/conversations/test/fixtures/question-names.json");
        let examples: Vec<serde_json::Value> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(examples.len(), 4);
        for example in examples {
            let text = |value: &serde_json::Value| value.as_str().map(str::to_owned);
            let asked = &example["permission"];
            let entry = PermissionEntry {
                question: text(&asked["question"]).unwrap(),
                command: text(&asked["command"]),
                options: asked["options"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|option| PermissionOption {
                        key: text(&option["key"]).unwrap(),
                        text: text(&option["text"]).unwrap(),
                    })
                    .collect(),
                escape: text(&asked["escape"]),
                ..PermissionEntry::default()
            };
            assert_eq!(Some(question_name(&entry)), text(&example["name"]));
        }
    }
}
