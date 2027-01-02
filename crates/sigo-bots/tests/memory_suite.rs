//! How well a Bot remembers a long conversation with its owner after its context was compacted one,
//! three and five times. See `memory_suite/README.md` for the run with a real model.
//!
//! The suite writes no summary and no prompt itself. It talks to the Bots service, which compacts
//! with its own code, so the same conversation measures whatever that code does today.

#![cfg(unix)]

#[path = "memory_suite/bench.rs"]
mod bench;
mod common;
#[path = "memory_suite/results.rs"]
mod results;
#[path = "memory_suite/scenario.rs"]
mod scenario;
#[path = "memory_suite/score.rs"]
mod score;

use std::path::{Path, PathBuf};

use bench::{Asked, Bench, Brain, History, Source};
use results::{Answered, Compaction, Run, Summaries};
use scenario::{Language, Scenario, WINDOWS};
use score::{Tally, score};

/// After how many compactions the Bot is asked.
const ASKED_AFTER: [usize; 3] = [1, 3, 5];

/// What a reader who forgets nothing answers from `context`, and nothing but that.
fn read(scenario: &Scenario, after: usize, context: &str) -> String {
    let facts = scenario.facts_after(after).map(|fact| {
        fact.value_after(after)
            .filter(|value| value.is_in(context))
            .map(scenario::Value::in_words)
    });
    let never_said = scenario.never_said.iter().map(|_| None);
    let lines = facts.chain(never_said).enumerate().map(|(i, answer)| {
        let answer = answer.unwrap_or_else(|| "unknown".to_owned());
        format!("{}. {answer}", i + 1)
    });
    lines.collect::<Vec<_>>().join("\n")
}

/// A summary with everything that holds, as a model would write it that loses nothing.
fn whole_summary(scenario: &Scenario, after: usize) -> String {
    let lines = scenario.facts_after(after).map(|fact| {
        let value = fact.value_after(after).unwrap();
        format!("{}: {}", fact.id, value.in_words())
    });
    lines.collect::<Vec<_>>().join("\n")
}

struct Measured {
    compactions: Vec<Compaction>,
    answers: Vec<Answered>,
    from_summary: Vec<Answered>,
    /// How often the conversation itself used a real model.
    calls: usize,
}

/// One conversation from its first message to its last question. `summarizes` is the model of each
/// compaction. `asked` asks a copy of the Bot, so that no answer reminds it of anything.
async fn run(
    scenario: &Scenario,
    windows: usize,
    summarizes: impl Fn(usize) -> Brain,
    asked: impl AsyncFn(&Bench, usize, History) -> Asked,
) -> Measured {
    let mut bench = Bench::create().await;
    let (mut compactions, mut answers, mut from_summary) = (Vec::new(), Vec::new(), Vec::new());
    for window in 1..=windows {
        for turn in scenario.window(window) {
            bench.brain(&Brain::Says(turn.assistant.clone()));
            assert_eq!(bench.send(&turn.owner).await, turn.assistant);
        }
        bench.brain(&summarizes(window));
        let compacted = bench.compact().await;
        // Only the recorded baseline has such a one.
        assert!(
            compacted.source != Source::Fallback,
            "compaction {window} put something else in the place of a summary"
        );
        // Otherwise the model would read the facts themselves and not what is left of them.
        assert!(
            compacted.source == Source::Kept
                || compacted.through >= bench.seq_of(scenario, window).await,
            "compaction {window} leaves planted facts in the context: lengthen the end of a window"
        );
        compactions.push(Compaction::new(window, compacted));
        if ASKED_AFTER.contains(&window) {
            bench = bench.at_rest().await;
            // Without a summary nothing was replaced, and there is no history beside the context.
            let has_summary = bench.has_summary();
            for (history, into) in [
                (History::Searchable, &mut answers),
                (History::Gone, &mut from_summary),
            ] {
                if history == History::Gone && !has_summary {
                    continue;
                }
                let Asked {
                    text, looked_up, ..
                } = asked(&bench, window, history).await;
                let score = score(scenario, window, &text).unwrap();
                into.push(Answered {
                    after: window,
                    score,
                    looked_up: Some(looked_up),
                    text,
                });
            }
        }
    }
    Measured {
        compactions,
        answers,
        from_summary,
        calls: bench.calls(),
    }
}

/// The answers of a Bot that reads its whole prompt, which the program kept.
async fn attentive(scenario: &Scenario, bench: &Bench, after: usize, history: History) -> Asked {
    let questions = scenario.questions(after);
    let seen = bench
        .ask_a_copy(&Brain::Says("Wait.".to_owned()), history, &questions)
        .await;
    let (context, _) = seen.prompt.split_once(&scenario.ask).unwrap();
    let answer = Brain::Says(read(scenario, after, context));
    let asked = bench.ask_a_copy(&answer, history, &questions).await;
    assert_eq!(asked.calls, 0);
    asked
}

#[tokio::test]
async fn a_bot_whose_model_summarizes_well_remembers_everything() {
    let scenario = Scenario::load(Language::English);
    let summarizes = |window| {
        let summary = whole_summary(&scenario, window);
        Brain::Says(serde_json::json!({ "summary": summary, "constraints": [] }).to_string())
    };
    let asked =
        async |bench: &Bench, after, history| attentive(&scenario, bench, after, history).await;
    let Measured {
        compactions,
        answers,
        from_summary,
        calls,
    } = Box::pin(run(&scenario, WINDOWS, summarizes, asked)).await;
    assert_eq!(calls, 0);
    assert!(compactions.iter().all(|one| one.source == Source::Model));
    let after: Vec<usize> = answers.iter().map(|one| one.after).collect();
    assert_eq!(after, ASKED_AFTER);
    let all = |right| Tally {
        right,
        unknown: 0,
        invented: 0,
    };
    for answers in [&answers, &from_summary] {
        let facts: Vec<Tally> = answers.iter().map(|one| one.score.facts).collect();
        assert_eq!(facts, [all(17), all(34), all(45)]);
    }
    assert!(
        answers
            .iter()
            .all(|one| one.score.early == all(17) && one.score.never_said == all(8))
    );
}

#[tokio::test]
async fn a_bot_whose_model_never_summarizes_still_has_everything_that_was_said() {
    let scenario = Scenario::load(Language::Chinese);
    let asked =
        async |bench: &Bench, after, history| attentive(&scenario, bench, after, history).await;
    let Measured {
        compactions,
        answers,
        from_summary,
        ..
    } = Box::pin(run(&scenario, 3, |_| Brain::Fails, asked)).await;
    assert_eq!(from_summary, []);
    // Each failure leaves the same behind, so more of them would show nothing new.
    assert_eq!(compactions.len(), 3);
    assert!(compactions.iter().all(|one| one.source == Source::Kept));
    assert_eq!(answers.len(), 2);
    for answered in &answers {
        let facts = answered.score.facts;
        assert_eq!((facts.right, facts.invented), (facts.total(), 0));
    }
}

/// The shape of what Sigo did in January 2027 when a summary failed, written down here so that the
/// numbers of the baseline keep their meaning after that code is gone.
#[test]
fn the_last_twelve_lines_score_far_below_a_summary() {
    for language in Language::ALL {
        let scenario = Scenario::load(language);
        for after in ASKED_AFTER {
            let turns: Vec<_> = (1..=after)
                .flat_map(|window| scenario.window(window))
                .collect();
            let lines = turns
                .iter()
                .flat_map(|turn| [turn.owner.as_str(), &turn.assistant]);
            let lines: Vec<&str> = lines.collect();
            let recap = lines[lines.len() - 12..].join("\n");
            let right = |context: &str| {
                let score = score(&scenario, after, &read(&scenario, after, context)).unwrap();
                assert_eq!(score.facts.invented, 0);
                (score.facts.right, score.facts.total())
            };
            let (of_summary, all) = right(&whole_summary(&scenario, after));
            assert_eq!(of_summary, all);
            let (of_recap, _) = right(&recap);
            assert!(
                of_recap * 10 <= all,
                "{language:?} after {after}: {of_recap} of {all}"
            );
        }
    }
}

fn recorded() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/memory_suite/results")
}

/// A changed question or rule of scoring would make the recorded numbers say something else.
#[test]
fn recorded_numbers_follow_from_the_recorded_answers() {
    for entry in std::fs::read_dir(recorded()).unwrap() {
        let folder = entry.unwrap().path();
        let runs = results::load(&folder);
        assert_ne!(runs, [], "{} has no run", folder.display());
        for run in &runs {
            let scenario = Scenario::load(run.language);
            for answered in run.answers.iter().chain(&run.from_summary) {
                let again = score(&scenario, answered.after, &answered.text).unwrap();
                assert_eq!(again, answered.score, "{:?} {}", run.language, run.number);
            }
        }
        let table = std::fs::read_to_string(folder.join("table.md")).unwrap();
        assert_eq!(table, results::table(&runs));
    }
}

fn setting(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}, see memory_suite/README.md"))
}

fn said_by(program: &str, args: &[&str]) -> String {
    let output = std::process::Command::new(program)
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{program} failed");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// Skips every run whose file is there, so that a run that was cut off goes on where it was.
async fn measure(language: Language) {
    let cli = setting("SIGO_MEMORY_CLI");
    let folder = recorded().join(setting("SIGO_MEMORY_RESULTS"));
    let runs: usize = setting("SIGO_MEMORY_RUNS").parse().unwrap();
    std::fs::create_dir_all(&folder).unwrap();
    let scenario = Scenario::load(language);
    let commit = said_by("git", &["rev-parse", "HEAD"]);
    let ways = match std::env::var("SIGO_MEMORY_WAYS").as_deref() {
        Ok("work") => vec![Summaries::Work],
        _ => vec![Summaries::Work, Summaries::Fail],
    };
    for (summaries, number) in ways
        .into_iter()
        .flat_map(|summaries| (1..=runs).map(move |number| (summaries, number)))
    {
        let path = folder.join(Run::file_name(language, summaries, number));
        if path.exists() {
            continue;
        }
        let real = || Brain::Real(PathBuf::from(&cli));
        let summarizes = |_| match summaries {
            Summaries::Work => real(),
            Summaries::Fail => Brain::Fails,
        };
        let asked_calls = std::cell::Cell::new(0);
        let model = std::cell::RefCell::new(String::new());
        let asked = async |bench: &Bench, after, history| {
            let questions = scenario.questions(after);
            let asked = bench.ask_a_copy(&real(), history, &questions).await;
            asked_calls.set(asked_calls.get() + asked.calls);
            model.borrow_mut().clone_from(asked.model.as_ref().unwrap());
            asked
        };
        let Measured {
            compactions,
            answers,
            from_summary,
            calls,
        } = Box::pin(run(&scenario, WINDOWS, summarizes, asked)).await;
        let run = Run {
            language,
            summaries,
            number,
            commit: commit.clone(),
            cli: said_by(&cli, &["--version"]),
            model: model.into_inner(),
            model_calls: calls + asked_calls.get(),
            compactions,
            answers,
            from_summary,
        };
        let json = serde_json::to_string_pretty(&run).unwrap();
        std::fs::write(path, json + "\n").unwrap();
    }
    std::fs::write(
        folder.join("table.md"),
        results::table(&results::load(&folder)),
    )
    .unwrap();
}

#[tokio::test]
#[ignore = "asks a real model: see memory_suite/README.md"]
async fn a_real_model_remembers_in_english() {
    Box::pin(measure(Language::English)).await;
}

#[tokio::test]
#[ignore = "asks a real model: see memory_suite/README.md"]
async fn a_real_model_remembers_in_chinese() {
    Box::pin(measure(Language::Chinese)).await;
}
