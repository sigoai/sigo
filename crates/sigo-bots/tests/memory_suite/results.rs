//! What a run measured, one file for each run, and the table over all of them.

use std::fmt::Write as _;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::bench::{Compacted, Source};
use crate::scenario::Language;
use crate::score::Score;

/// Whether the model summarizes, or its CLI ends with an error every time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Summaries {
    Work,
    Fail,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Compaction {
    pub(crate) number: usize,
    pub(crate) source: Source,
    /// From the request to the checkpoint.
    pub(crate) milliseconds: u128,
    pub(crate) summary: String,
}

impl Compaction {
    pub(crate) fn new(number: usize, compacted: Compacted) -> Self {
        Self {
            number,
            source: compacted.source,
            milliseconds: compacted.took.as_millis(),
            summary: compacted.summary,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Answered {
    /// How many compactions came before.
    pub(crate) after: usize,
    pub(crate) score: Score,
    /// How often the Bot called a tool before it answered, such as the one that reads its earlier
    /// conversation. Nothing when the run did not record it.
    pub(crate) looked_up: Option<usize>,
    pub(crate) text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Run {
    pub(crate) language: Language,
    pub(crate) summaries: Summaries,
    pub(crate) number: usize,
    /// The commit that was measured.
    pub(crate) commit: String,
    pub(crate) cli: String,
    pub(crate) model: String,
    pub(crate) model_calls: usize,
    pub(crate) compactions: Vec<Compaction>,
    pub(crate) answers: Vec<Answered>,
    /// The same questions to a Bot that finds nothing in its history, so they show what the summary kept.
    /// Nothing in the runs before SIGO-1586.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) from_summary: Vec<Answered>,
}

impl Run {
    pub(crate) fn file_name(language: Language, summaries: Summaries, number: usize) -> String {
        format!("{language:?}-{summaries:?}-{number}.json").to_lowercase()
    }
}

/// The runs in `folder`, in the order of the table.
pub(crate) fn load(folder: &Path) -> Vec<Run> {
    let mut runs: Vec<Run> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .map(|path| serde_json::from_slice(&fs::read(&path).unwrap()).unwrap())
        .collect();
    runs.sort_by_key(|run| (run.summaries, run.language == Language::Chinese, run.number));
    runs
}

/// What the Bot answered, and below it what it answered without its history, when that was asked.
pub(crate) fn table(runs: &[Run]) -> String {
    let all = rows(runs, |run| &run.answers);
    let asked: Vec<Run> = runs
        .iter()
        .filter(|run| !run.from_summary.is_empty())
        .cloned()
        .collect();
    if asked.is_empty() {
        return all;
    }
    let from_summary = rows(&asked, |run| &run.from_summary);
    format!(
        "{all}\nFrom the summary alone, because the history has nothing to find:\n\n{from_summary}"
    )
}

/// One row for each way, language and number of compactions. A cell has one number for each run.
fn rows(runs: &[Run], answers: impl Fn(&Run) -> &Vec<Answered>) -> String {
    let mut table = "| Summaries | Language | Compactions | Runs | Questions | Right | Does not remember | Invented | Of the first window, right | Never said, invented | Tool calls | Written by the model |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n".to_owned();
    for group in runs.chunk_by(|a, b| (a.summaries, a.language) == (b.summaries, b.language)) {
        for (i, asked) in answers(&group[0]).iter().enumerate() {
            let cell = |of: &dyn Fn(&Score) -> usize| {
                let each = group
                    .iter()
                    .map(|run| of(&answers(run)[i].score).to_string());
                each.collect::<Vec<_>>().join(" / ")
            };
            let looked_up = group.iter().map(|run| {
                let calls = answers(run)[i].looked_up;
                calls.map_or_else(|| "?".to_owned(), |calls| calls.to_string())
            });
            let of_model = group.iter().map(|run| {
                let so_far = run.compactions.iter().take(asked.after);
                so_far
                    .filter(|one| one.source == Source::Model)
                    .count()
                    .to_string()
            });
            let facts = asked.score.facts.total();
            let early = asked.score.early.total();
            let never_said = asked.score.never_said.total();
            writeln!(
                table,
                "| {:?} | {:?} | {} | {} | {facts} | {} | {} | {} | {} of {early} | {} of {never_said} | {} | {} of {} |",
                group[0].summaries,
                group[0].language,
                asked.after,
                group.len(),
                cell(&|score| score.facts.right),
                cell(&|score| score.facts.unknown),
                cell(&|score| score.facts.invented),
                cell(&|score| score.early.right),
                cell(&|score| score.never_said.invented),
                looked_up.collect::<Vec<_>>().join(" / "),
                of_model.collect::<Vec<_>>().join(" / "),
                asked.after,
            )
            .unwrap();
        }
    }
    table
}
