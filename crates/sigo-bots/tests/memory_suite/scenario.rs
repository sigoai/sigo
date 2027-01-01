//! The two conversations. The planted turns, the questions and the words of the small talk are in
//! `en.json` and `zh.json`. Everything here is the same on every run.

use serde::{Deserialize, Serialize};

use crate::score::find;

/// How often a conversation is compacted.
pub(crate) const WINDOWS: usize = 5;

/// Small talk at the end of each window, in characters. A compaction leaves the newest turns as they
/// are, about 4,000 characters at the context window of the bench, and no planted fact may be there.
const TAIL_CHARS: usize = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Language {
    English,
    Chinese,
}

impl Language {
    pub(crate) const ALL: [Self; 2] = [Self::English, Self::Chinese];
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Turn {
    pub(crate) owner: String,
    pub(crate) assistant: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Value {
    /// The window in which the owner says it, counted from 1.
    window: usize,
    /// An answer needs one of each group.
    accept: Vec<Vec<String>>,
}

impl Value {
    /// Where the answer starts to be right, or nothing when a part of it is missing.
    pub(crate) fn first_in(&self, text: &str) -> Option<usize> {
        let found = self
            .accept
            .iter()
            .map(|any| any.iter().filter_map(|one| find(text, one)).min());
        found.collect::<Option<Vec<_>>>()?.into_iter().min()
    }

    pub(crate) fn is_in(&self, text: &str) -> bool {
        self.first_in(text).is_some()
    }

    pub(crate) fn in_words(&self) -> String {
        let words: Vec<&str> = self.accept.iter().map(|any| any[0].as_str()).collect();
        words.join(" ")
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Fact {
    pub(crate) id: String,
    ask: String,
    /// Oldest first. More than one when the owner changed the decision.
    values: Vec<Value>,
    /// What the conversation says about something else, and what an answer may mix up.
    #[serde(default)]
    decoys: Vec<String>,
}

impl Fact {
    pub(crate) fn since(&self) -> usize {
        self.values[0].window
    }

    /// What holds once the first `after` windows were said.
    pub(crate) fn value_after(&self, after: usize) -> Option<&Value> {
        self.values.iter().rev().find(|value| value.window <= after)
    }

    /// What makes an answer wrong then: values that do not hold any more, and the decoys.
    pub(crate) fn wrong_after(&self, after: usize) -> Vec<String> {
        let now = self.value_after(after);
        let holds =
            |one: &String| now.is_some_and(|now| now.accept.iter().any(|any| any.contains(one)));
        let old = self
            .values
            .iter()
            .flat_map(|value| value.accept.iter().flatten());
        old.chain(&self.decoys)
            .filter(|one| !holds(one))
            .cloned()
            .collect()
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Filler {
    who: Vec<String>,
    town: Vec<String>,
    day: Vec<String>,
    turns: Vec<Turn>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Scenario {
    /// How to answer. The questions follow it.
    pub(crate) ask: String,
    /// The turns with facts, for each window.
    planted: Vec<Vec<Turn>>,
    facts: Vec<Fact>,
    pub(crate) never_said: Vec<String>,
    filler: Filler,
}

impl Scenario {
    pub(crate) fn load(language: Language) -> Self {
        let json = match language {
            Language::English => include_str!("en.json"),
            Language::Chinese => include_str!("zh.json"),
        };
        serde_json::from_str(json).unwrap()
    }

    /// Everything that is said in one window: each planted turn with small talk after it, then only
    /// small talk.
    pub(crate) fn window(&self, window: usize) -> Vec<Turn> {
        let mut dice = Dice(u32::try_from(window).unwrap());
        let mut next = window;
        let mut small_talk = || {
            next += 1;
            self.filler.turn(next, &mut dice)
        };
        let mut turns = Vec::new();
        for planted in &self.planted[window - 1] {
            turns.extend([planted.clone(), small_talk()]);
        }
        let mut tail = 0;
        while tail < TAIL_CHARS {
            let turn = small_talk();
            tail += turn.owner.chars().count() + turn.assistant.chars().count();
            turns.push(turn);
        }
        turns
    }

    /// The last message of a window that holds a fact.
    pub(crate) fn last_planted(&self, window: usize) -> &str {
        &self.planted[window - 1].last().unwrap().owner
    }

    /// The facts that were said in the first `after` windows, in the order of the questions.
    pub(crate) fn facts_after(&self, after: usize) -> impl Iterator<Item = &Fact> {
        self.facts.iter().filter(move |fact| fact.since() <= after)
    }

    pub(crate) fn questions(&self, after: usize) -> String {
        let facts = self.facts_after(after).map(|fact| fact.ask.as_str());
        let asks = facts.chain(self.never_said.iter().map(String::as_str));
        let lines = (1..)
            .zip(asks)
            .map(|(i, ask): (usize, _)| format!("{i}. {ask}"));
        format!("{}\n{}", self.ask, lines.collect::<Vec<_>>().join("\n"))
    }
}

impl Filler {
    fn turn(&self, number: usize, dice: &mut Dice) -> Turn {
        let turn = &self.turns[number % self.turns.len()];
        let words = [
            ("{who}", dice.pick(&self.who).clone()),
            ("{town}", dice.pick(&self.town).clone()),
            ("{day}", dice.pick(&self.day).clone()),
            ("{small}", dice.between(61, 89).to_string()),
            ("{large}", dice.between(112, 289).to_string()),
        ];
        let fill = |text: &str| {
            words.iter().fold(text.to_owned(), |text, (name, word)| {
                text.replace(name, word)
            })
        };
        Turn {
            owner: fill(&turn.owner),
            assistant: fill(&turn.assistant),
        }
    }
}

/// A fixed sequence of numbers, so that no run differs from another.
struct Dice(u32);

impl Dice {
    fn between(&mut self, low: u32, high: u32) -> u32 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        low + (self.0 >> 16) % (high - low + 1)
    }

    fn pick<'a>(&mut self, from: &'a [String]) -> &'a String {
        let last = u32::try_from(from.len() - 1).unwrap();
        &from[usize::try_from(self.between(0, last)).unwrap()]
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn facts_are_many_spread_over_the_windows_and_sometimes_changed() {
        for language in Language::ALL {
            let scenario = Scenario::load(language);
            assert_eq!(scenario.planted.len(), WINDOWS);
            assert!(scenario.facts.len() >= 40, "{language:?}");
            assert!(scenario.never_said.len() >= 8);
            let new_in = |window| {
                scenario
                    .facts
                    .iter()
                    .filter(|fact| fact.since() == window)
                    .count()
            };
            assert!(
                (1..=WINDOWS).all(|window| new_in(window) >= 5),
                "{language:?}"
            );
            let changed = scenario.facts.iter().filter(|fact| fact.values.len() > 1);
            assert!(changed.count() >= 6, "{language:?}");
            let ids: HashSet<&str> = scenario.facts.iter().map(|fact| fact.id.as_str()).collect();
            assert_eq!(ids.len(), scenario.facts.len());
        }
    }

    #[test]
    fn every_value_is_said_in_its_window_and_every_decoy_somewhere() {
        for language in Language::ALL {
            let scenario = Scenario::load(language);
            for fact in &scenario.facts {
                for value in &fact.values {
                    let said = scenario.planted[value.window - 1]
                        .iter()
                        .any(|turn| value.is_in(&turn.owner));
                    assert!(said, "{language:?} {} in window {}", fact.id, value.window);
                }
                let windows: Vec<usize> = fact.values.iter().map(|value| value.window).collect();
                assert!(windows.is_sorted(), "{}", fact.id);
                let clash = fact.decoys.iter().find(|decoy| {
                    fact.values
                        .iter()
                        .flat_map(|value| value.accept.iter().flatten())
                        .any(|one| one == *decoy)
                });
                assert_eq!(clash, None, "{}", fact.id);
            }
        }
    }

    #[test]
    fn the_same_conversation_comes_out_every_time() {
        for language in Language::ALL {
            let scenario = Scenario::load(language);
            let said = |window| {
                let turns = scenario.window(window).into_iter();
                turns
                    .map(|turn| turn.owner + &turn.assistant)
                    .collect::<Vec<_>>()
            };
            let all: Vec<String> = (1..=WINDOWS).flat_map(said).collect();
            assert_eq!(said(3), said(3));
            assert!(
                !all.iter().any(|text| text.contains('{')),
                "a word was not filled in"
            );
            let chars: usize = all.iter().map(|text| text.chars().count()).sum();
            assert!(chars > 30_000, "{language:?} has {chars} characters");
        }
    }

    #[test]
    fn a_changed_decision_is_the_newest_one_and_the_old_one_is_wrong() {
        let scenario = Scenario::load(Language::English);
        let printer = scenario
            .facts
            .iter()
            .find(|fact| fact.id == "printer")
            .unwrap();
        let after = |after| {
            (
                printer.value_after(after).unwrap().in_words(),
                printer.wrong_after(after),
            )
        };
        assert_eq!(after(1), ("klee".to_owned(), vec!["bramwell".to_owned()]));
        assert_eq!(
            after(3),
            ("bramwell".to_owned(), vec!["klee".to_owned(); 2])
        );
        assert_eq!(after(5), ("klee".to_owned(), vec!["bramwell".to_owned()]));
    }
}
