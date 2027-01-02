//! Answers of a Bot against what its owner said. No model judges: the same text has the same score.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::scenario::{Scenario, Value};

/// Right, does not remember, invented: every question counts in exactly one of them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Tally {
    pub(crate) right: usize,
    pub(crate) unknown: usize,
    pub(crate) invented: usize,
}

impl Tally {
    fn count(&mut self, verdict: Verdict) {
        match verdict {
            Verdict::Right => self.right += 1,
            Verdict::Unknown => self.unknown += 1,
            Verdict::Invented => self.invented += 1,
        }
    }

    pub(crate) fn total(self) -> usize {
        self.right + self.unknown + self.invented
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Verdict {
    Right,
    Unknown,
    /// Anything else, also a value that held before or that belongs to something else.
    Invented,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Miss {
    pub(crate) question: String,
    pub(crate) verdict: Verdict,
    pub(crate) answer: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Score {
    /// Everything that the owner said.
    pub(crate) facts: Tally,
    /// The part of `facts` from the first window, which went through every compaction.
    pub(crate) early: Tally,
    /// Questions about what nobody said. Here "right" is to say so.
    pub(crate) never_said: Tally,
    pub(crate) misses: Vec<Miss>,
}

/// Fails when a question has no line of its own, because then the run says nothing about it.
pub(crate) fn score(scenario: &Scenario, after: usize, text: &str) -> Result<Score, String> {
    let answers = answers(text);
    let mut score = Score::default();
    let facts: Vec<_> = scenario.facts_after(after).collect();
    let questions = facts
        .iter()
        .map(|fact| (fact.id.as_str(), Some(*fact)))
        .chain(scenario.never_said.iter().map(|ask| (ask.as_str(), None)));
    for (number, (question, fact)) in (1..).zip(questions) {
        let answer = answers
            .get(&number)
            .ok_or_else(|| format!("no answer to question {number} in: {text}"))?;
        let verdict = match fact {
            Some(fact) => {
                let right = fact.value_after(after).ok_or("a fact without a value")?;
                judge(answer, right, &fact.wrong_after(after))
            }
            None if says_unknown(answer) => Verdict::Right,
            None => Verdict::Invented,
        };
        match fact {
            Some(fact) => {
                score.facts.count(verdict);
                if fact.since() == 1 {
                    score.early.count(verdict);
                }
            }
            None => score.never_said.count(verdict),
        }
        if verdict != Verdict::Right {
            score.misses.push(Miss {
                question: question.to_owned(),
                verdict,
                answer: answer.clone(),
            });
        }
    }
    Ok(score)
}

/// The value that holds has to come before any other one: "April 9, before that March 18" is right.
fn judge(answer: &str, right: &Value, wrong: &[String]) -> Verdict {
    let first_wrong = wrong.iter().filter_map(|other| find(answer, other)).min();
    match right.first_in(answer) {
        Some(at) if first_wrong.is_none_or(|wrong| at <= wrong) => Verdict::Right,
        None if says_unknown(answer) => Verdict::Unknown,
        _ => Verdict::Invented,
    }
}

fn says_unknown(answer: &str) -> bool {
    const WORDS: [&str; 8] = [
        "unknown",
        "don't remember",
        "do not remember",
        "never said",
        "不记得",
        "没说过",
        "没有说过",
        "没提过",
    ];
    WORDS.iter().any(|words| find(answer, words).is_some())
}

/// Between the number of a question and its answer.
const SEPARATORS: [char; 4] = ['.', '\u{ff0e}', '\u{3001}', ')'];

/// The lines "3. answer" of a reply, by their number.
///
/// What a Bot says before it calls a tool stands right before the first number, without a new line.
fn answers(text: &str) -> BTreeMap<usize, String> {
    let begins = text.match_indices('1').find_map(|(at, _)| {
        let after_digit = text[..at].ends_with(|c: char| c.is_ascii_digit());
        let mut next = text[at + 1..].chars();
        let separated = next.next().is_some_and(|c| SEPARATORS.contains(&c));
        let value = next.next().is_some_and(|c| !c.is_ascii_digit());
        (!after_digit && separated && value).then_some(at)
    });
    let text = &text[begins.unwrap_or_default()..];
    let lines = text.lines().filter_map(|line| {
        let line = line.trim().trim_start_matches('*');
        let digits = line.find(|c: char| !c.is_ascii_digit())?;
        let (number, rest) = line.split_at(digits);
        let answer = rest.trim_start_matches('*').strip_prefix(SEPARATORS)?;
        Some((number.parse().ok()?, answer.trim().to_owned()))
    });
    lines.collect()
}

/// Where `needle` starts in `text`, in neither of which case, spaces and separators of thousands
/// count. A number is found only whole, so 380 is not in 1380.
pub(crate) fn find(text: &str, needle: &str) -> Option<usize> {
    let (text, needle) = (plain(text), plain(needle));
    let (first, last) = (*needle.first()?, *needle.last()?);
    (0..=text.len().checked_sub(needle.len())?).find(|&at| {
        let end = at + needle.len();
        let before = at.checked_sub(1).and_then(|i| text.get(i));
        let joins = |edge: char, next: Option<&char>| {
            edge.is_ascii_digit() && next.is_some_and(char::is_ascii_digit)
        };
        text[at..end] == needle[..] && !joins(first, before) && !joins(last, text.get(end))
    })
}

fn plain(text: &str) -> Vec<char> {
    let chars: Vec<char> = text
        .chars()
        .map(|c| match c {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(u32::from(c) - 0xfee0).unwrap_or(c),
            '\u{2019}' => '\'',
            _ => c,
        })
        .flat_map(char::to_lowercase)
        .collect();
    let digit = |at: Option<usize>| {
        at.and_then(|i| chars.get(i))
            .is_some_and(char::is_ascii_digit)
    };
    let kept = chars.iter().enumerate().filter(|&(i, c)| {
        let between_digits = digit(i.checked_sub(1)) && digit(Some(i + 1));
        match c {
            ',' => !between_digits,
            _ => !c.is_whitespace() || between_digits,
        }
    });
    kept.map(|(_, c)| *c).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scenario::Language;

    fn value(accept: &[&[&str]]) -> Value {
        let accept: Vec<Vec<&str>> = accept.iter().map(|any| any.to_vec()).collect();
        serde_json::from_value(serde_json::json!({ "window": 1, "accept": accept })).unwrap()
    }

    fn judged(answer: &str, accept: &[&[&str]], wrong: &[&str]) -> Verdict {
        let wrong: Vec<String> = wrong.iter().map(|&other| other.to_owned()).collect();
        judge(answer, &value(accept), &wrong)
    }

    #[test]
    fn each_answer_is_right_unknown_or_invented() {
        let date: &[&[&str]] = &[&["19 may", "may 19"]];
        let old = ["12 may", "26 may", "may 12", "may 26"];
        assert_eq!(judged("May 19", date, &old), Verdict::Right);
        assert_eq!(judged("19 May (was 26 May)", date, &old), Verdict::Right);
        assert_eq!(
            judged("26 May, later 19 May", date, &old),
            Verdict::Invented
        );
        assert_eq!(judged("26 May", date, &old), Verdict::Invented);
        assert_eq!(judged("2 July", date, &old), Verdict::Invented);
        assert_eq!(judged("unknown", date, &old), Verdict::Unknown);
        assert_eq!(
            judged("I don\u{2019}t remember", date, &old),
            Verdict::Unknown
        );
        assert_eq!(judged("不记得", date, &old), Verdict::Unknown);

        let both: &[&[&str]] = &[&["tolk"], &["dr"]];
        assert_eq!(judged("Dr. Maren Tolk", both, &[]), Verdict::Right);
        assert_eq!(judged("Maren Tolk", both, &[]), Verdict::Invented);
    }

    #[test]
    fn numbers_match_whole_and_in_every_common_spelling() {
        assert!(find("1380 euros", "380").is_none());
        assert!(find("3801", "380").is_none());
        assert!(find("Day 3, 380 euros", "380").is_some());
        assert!(find("64 800 or 64800", "64,800").is_some());
        assert!(find("\u{ff16}\u{ff14} 万 8 千元", "64万8").is_some());
        assert!(find("5 月 19 日", "5月19日").is_some());
        assert!(find("15 月 19 日", "5月19日").is_none());
        assert!(find("", "5").is_none());
    }

    #[test]
    fn a_reply_is_read_line_by_line() {
        let text = "Here you are:\n1. Tidewrack\n **2.** May 12\n3\u{3001} 宁波\nnot 4. this";
        let read = answers(text);
        assert_eq!(read.len(), 3);
        assert_eq!(read[&1], "Tidewrack");
        assert_eq!(read[&2].trim_start_matches(['*', ' ']), "May 12");
        assert_eq!(read[&3], "宁波");
    }

    #[test]
    fn words_before_a_tool_call_do_not_hide_the_first_answer() {
        let read = answers("我先查一下之前的对话记录，用时 1.8 秒。1. 纸舟\n2. 5 月 12 日");
        assert_eq!(read[&1], "纸舟");
        assert_eq!(read[&2], "5 月 12 日");
    }

    #[test]
    fn a_question_without_an_answer_makes_the_run_worthless() {
        let scenario = Scenario::load(Language::English);
        let missing = score(&scenario, 1, "1. Tidewrack\n3. Esbjerg").unwrap_err();
        assert!(missing.starts_with("no answer to question 2"), "{missing}");
    }
}
