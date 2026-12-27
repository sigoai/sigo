//! Which tools a Bot's words describe. A tool matches when every word that says something is in its
//! name, its description, its parameters or the name of its service, so a search that fits nothing
//! finds nothing (ADR-0110).

use std::collections::HashSet;

use crate::mcp_manifest::McpLiveTool;

/// Words of a request that say nothing about a tool.
const FILLER: &[&str] = &[
    "a", "all", "an", "and", "any", "at", "by", "for", "from", "in", "into", "is", "it", "me",
    "my", "new", "of", "on", "or", "our", "some", "that", "the", "this", "to", "tool", "tools",
    "with",
];

/// The words of one request, as [`words`] writes them.
pub(crate) struct ToolQuery(HashSet<String>);

impl ToolQuery {
    /// `None` when the text has no word that says what a tool does.
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let words: HashSet<String> = split(text)
            .filter(|word| !FILLER.contains(&word.as_str()))
            .map(|word| stem(&word).to_owned())
            .collect();
        (!words.is_empty()).then_some(Self(words))
    }

    /// How well the tool fits, the best rank first in order, or `None` when a word is missing.
    pub(crate) fn rank(&self, service: &str, tool: &McpLiveTool) -> Option<Rank> {
        let name = words(&tool.name);
        let mut said: HashSet<String> = words(&tool.description);
        said.extend(words(service));
        if let Some(parameters) = tool.input_schema.get("properties")
            && let Some(parameters) = parameters.as_object()
        {
            said.extend(parameters.keys().flat_map(|key| words(key)));
        }
        if !self.0.iter().all(|w| name.contains(w) || said.contains(w)) {
            return None;
        }
        let named = self.0.intersection(&name).count();
        Some(Rank {
            words_not_in_name: self.0.len() - named,
            other_words_in_name: name.len() - named,
        })
    }
}

/// Orders the tools that match: the one whose name says the most, and little else, comes first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Rank {
    words_not_in_name: usize,
    other_words_in_name: usize,
}

fn words(text: &str) -> HashSet<String> {
    split(text).map(|word| stem(&word).to_owned()).collect()
}

/// Lower-case words. `listIssues` is two, as `list_issues` is.
fn split(text: &str) -> impl Iterator<Item = String> {
    let mut spaced = String::with_capacity(text.len());
    let mut after_lower = false;
    for c in text.chars() {
        if after_lower && c.is_uppercase() {
            spaced.push(' ');
        }
        after_lower = c.is_lowercase() || c.is_numeric();
        if c.is_alphanumeric() {
            spaced.extend(c.to_lowercase());
        } else {
            spaced.push(' ');
        }
    }
    spaced
        .split_whitespace()
        .map(ToOwned::to_owned)
        .collect::<Vec<_>>()
        .into_iter()
}

/// The word without its English ending, so `issues` is `issue` and `creating` is `create`. What is
/// left need not be a word.
fn stem(word: &str) -> &str {
    const SHORTEST: usize = 3;
    if !word.is_ascii() {
        return word;
    }
    let without = |word: &'_ str, ending: &str| -> Option<usize> {
        word.strip_suffix(ending)
            .map(str::len)
            .filter(|left| *left >= SHORTEST)
    };
    let mut left = word;
    if !left.ends_with("ss")
        && let Some(end) = without(left, "s")
    {
        left = &left[..end];
    }
    if let Some(end) = without(left, "ing").or_else(|| without(left, "ed")) {
        left = &left[..end];
    }
    if let Some(end) = without(left, "e") {
        left = &left[..end];
    }
    // `run` and `running`, `reply` and `replies`.
    if let Some(end) = without(left, "i").or_else(|| without(left, "y")) {
        return &left[..end];
    }
    match left.as_bytes() {
        [.., before, last] if left.len() > SHORTEST && before == last => &left[..left.len() - 1],
        _ => left,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn tool(name: &str, description: &str) -> McpLiveTool {
        McpLiveTool {
            name: name.to_owned(),
            description: description.to_owned(),
            input_schema: json!({ "type": "object", "properties": { "teamId": {} } }),
            read_only_hint: None,
            destructive_hint: None,
        }
    }

    fn matches(query: &str, tool: &McpLiveTool) -> bool {
        ToolQuery::parse(query)
            .unwrap()
            .rank("Linear", tool)
            .is_some()
    }

    #[test]
    fn every_word_has_to_be_there() {
        let save = tool("save_issue", "Create or update an issue");
        for query in [
            "create an issue",
            "creating new issues",
            "update issue in Linear",
            "issues of a team",
        ] {
            assert!(matches(query, &save), "{query}");
        }
        for query in ["delete issue", "create project", "issu"] {
            assert_eq!(matches(query, &save), query == "issu", "{query}");
        }
        assert!(ToolQuery::parse("all of the tools").is_none());
        assert!(ToolQuery::parse(" -- ").is_none());
    }

    #[test]
    fn the_forms_of_a_word_are_one_word() {
        for (one, other) in [
            ("reply", "replies"),
            ("run", "running"),
            ("call", "called"),
            ("search", "searches"),
            ("delete", "deleting"),
            ("access", "access"),
        ] {
            assert_eq!(stem(one), stem(other), "{one} {other}");
        }
        assert!(matches("list pull requests", &tool("listPullRequest", "")));
        assert_ne!(stem("team"), stem("term"));
    }

    #[test]
    fn a_name_that_says_it_all_comes_first() {
        let query = ToolQuery::parse("list issues").unwrap();
        let rank = |name, description| query.rank("Linear", &tool(name, description)).unwrap();
        let exact = rank("list_issues", "");
        let longer = rank("list_issue_labels", "");
        let described = rank("get_board", "Lists the issues of a board");
        assert!(exact < longer && longer < described);
    }
}
