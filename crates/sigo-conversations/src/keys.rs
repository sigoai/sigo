//! Presses the keys that answer an agent, by looking before every one that decides (ADR-0102):
//! move the cursor, see that it stands on the right row, then confirm.

use std::time::Duration;

use crate::ChatTerminal;
use crate::chat::ChatChoice;
use tokio::time::{Instant, sleep};

use crate::adapter::{Adapter, Change};
use crate::look::{List, Look, look, same_words};
use crate::model::AskQuestion;
use crate::paint::Screen;
use crate::ports::{InputFailure, TerminalPort};

/// How one agent takes answers.
#[derive(Debug)]
pub(crate) struct KeyFacts {
    /// Brings the keys to its question; without it they go to the message field.
    pub focus: Option<&'static str>,
    pub own_words: OwnWords,
    pub refusal: Refusal,
    /// Ends the turn; none when core's interrupt does.
    pub stop: Option<&'static str>,
    /// A stopped message that had no answer yet comes back to its message field.
    pub hands_back: bool,
    pub completes: Completes,
}

impl KeyFacts {
    /// `message` with an end after which `Enter` sends it as it was written. The space closes the list of an agent that
    /// completes. Codex drops it (measured on codex-cli 0.179.0, SIGO-1302); `OpenCode` keeps it, and takes a command
    /// with a space behind it for a message (2.5.1).
    pub(crate) fn ready_to_send(&self, mut message: String) -> String {
        let completes = match self.completes {
            Completes::Nothing => false,
            Completes::Anything => !message.ends_with(' '),
            Completes::Files => {
                let last = message.rsplit(char::is_whitespace).next();
                last.is_some_and(|word| word.starts_with('@'))
            }
        };
        // A backslash before Enter makes a new line.
        if message.ends_with('\\') || completes {
            message.push(' ');
        }
        message
    }
}

/// While a message ends in one of these, a list to complete it is open and takes the `Enter`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Completes {
    Nothing,
    /// `@file`.
    Files,
    /// `@file`, `$skill` or `/command`.
    Anything,
}

/// Where a person's own answer to a question is typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OwnWords {
    /// On the row after the choices.
    AfterChoices,
    /// In a field that the row after the choices opens.
    OpensField,
    Anywhere,
}

/// How to say something with a `No`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// `Tab` on the row opens a field.
    Tab,
    /// Choose it, then send a message.
    Message,
}

/// Why the keys did not do it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Miss {
    /// What it was for is not on the screen any more. No key was pressed.
    Gone,
    /// The screen did not follow. Nothing was confirmed with the last key.
    Stuck,
    Input(InputFailure),
}

impl From<InputFailure> for Miss {
    fn from(failure: InputFailure) -> Self {
        Self::Input(failure)
    }
}

/// The answer to one question: choices by their place, or own words, or both.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Reply {
    pub choices: Vec<usize>,
    pub text: String,
}

const LOOK_EVERY: Duration = Duration::from_millis(15);
/// How long an agent may take to draw what a key did.
const DRAWS_WITHIN: Duration = Duration::from_millis(1500);
/// How long nothing Sigo knows has to be there before a list counts as gone.
const STAYS_AWAY_FOR: Duration = Duration::from_millis(300);
/// Longer than core watches for a turn after it typed something.
const RUNS_WITHIN: Duration = Duration::from_secs(8);
/// How the row for own words begins while nothing is typed there: `Type something else`.
const EMPTY_OWN_WORDS: &str = "Type something";
/// Nobody has typed on the row for own words.
pub(crate) fn is_empty_own_words(label: &str) -> bool {
    label.is_empty() || label.starts_with(EMPTY_OWN_WORDS)
}

/// `Next`, `Submit answers`: the rows that go on when all is chosen.
const GO_ON: &[&str] = &["Next", "Submit", "Submit answers"];

#[derive(Clone, Copy)]
enum Goal<'a> {
    /// The nth choice, in the agent's own order, and its words.
    Choice(usize, &'a str),
    /// The row after that many choices, whatever it says.
    After(usize),
    /// One of [`GO_ON`], after that many numbered rows.
    GoOn(usize),
}

impl Goal<'_> {
    /// How far down it is, or up when negative.
    fn distance(self, list: &List) -> Option<i64> {
        let numbered = |row: &crate::look::Row| row.number.map(i64::from);
        let here = list.rows.get(list.at)?;
        let below = |count: usize| i64::try_from(count).ok();
        // A small terminal hides rows, so numbers count, not places.
        let here_is = match numbered(here) {
            Some(number) => number,
            None if list.rows.iter().any(|row| row.number.is_some()) => {
                list.rows.iter().filter_map(numbered).max()? + 1
            }
            None => below(list.at)? + 1,
        };
        let there = match self {
            Self::Choice(at, _) => below(at)? + 1,
            Self::After(count) => below(count)? + 1,
            Self::GoOn(count) => {
                if let Some(at) = go_on_row(list) {
                    return Some(below(at)? - below(list.at)?);
                }
                below(count)? + 1
            }
        };
        Some(there - here_is)
    }

    /// The cursor is on it, and it says what it should.
    fn is_under(self, list: &List) -> bool {
        self.distance(list) == Some(0)
            && match self {
                Self::Choice(_, words) => list
                    .rows
                    .get(list.at)
                    .is_some_and(|row| says(&row.label, words)),
                Self::After(_) => true,
                Self::GoOn(_) => go_on_row(list) == Some(list.at),
            }
    }
}

fn go_on_row(list: &List) -> Option<usize> {
    list.rows
        .iter()
        .position(|row| GO_ON.contains(&row.label.as_str()))
}

fn bare(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// `shown` is these words, cut by a narrow terminal or with a mark behind them.
fn says(shown: &str, words: &str) -> bool {
    let (short, long) = (bare(shown), bare(words));
    same_words(shown, words)
        || (!short.is_empty() && long.starts_with(short.trim_end_matches('\u{2026}')))
        || (!long.is_empty() && short.starts_with(&long))
}

/// The list asks this. Agents put their own words before it, and a small terminal cuts it.
pub(crate) fn asks(list: &List, question: &str) -> bool {
    let (title, question) = (bare(&list.title), bare(question));
    !question.is_empty()
        && (title.contains(&question)
            || (title.chars().count() >= 8
                && question.contains(title.trim_end_matches('\u{2026}'))))
}

/// One agent's terminal and how to press its keys.
#[derive(Clone, Copy)]
pub(crate) struct Seat<'a> {
    pub port: &'a dyn TerminalPort,
    pub terminal: &'a ChatTerminal,
    pub adapter: &'static Adapter,
}

impl Seat<'_> {
    pub(crate) async fn screen(&self) -> Result<Screen, Miss> {
        self.port
            .paint(self.terminal)
            .await
            .map(|painted| Screen::parse(&painted))
            .ok_or(Miss::Input(InputFailure::Unavailable))
    }

    pub(crate) async fn look(&self) -> Result<Look, Miss> {
        Ok(look(&self.screen().await?, &self.adapter.screen))
    }

    /// Looks again and again until the screen gives an answer; none when the time is over.
    pub(crate) async fn until<T>(
        &self,
        within: Duration,
        mut found: impl FnMut(&Screen, &Look) -> Option<T>,
    ) -> Result<Option<T>, Miss> {
        let end = Instant::now() + within;
        loop {
            let screen = self.screen().await?;
            if let Some(found) = found(&screen, &look(&screen, &self.adapter.screen)) {
                return Ok(Some(found));
            }
            if Instant::now() >= end {
                return Ok(None);
            }
            sleep(LOOK_EVERY).await;
        }
    }

    pub(crate) async fn press(&self, keys: &[&str]) -> Result<(), Miss> {
        let keys = keys.iter().map(|key| (*key).to_owned()).collect();
        Ok(self.port.keys(self.terminal, keys).await?)
    }

    /// Pastes and presses `Enter`, also while the agent waits. Only after a look that allows it.
    async fn write(&self, text: &str) -> Result<(), Miss> {
        self.port
            .send(self.terminal, text.to_owned(), true)
            .await
            .map(|_| ())
            .map_err(Miss::Input)
    }

    /// Writes until the screen changed and shows that the agent took it. Core replies to text that starts no turn only
    /// after it watched for one for seconds.
    async fn write_until(&self, text: &str, taken: impl Fn(&Look) -> bool) -> Result<(), Miss> {
        let before = self.screen().await?.texts();
        let seen = self.until(RUNS_WITHIN, |screen, look| {
            (screen.texts() != before && taken(look)).then_some(())
        });
        tokio::select! {
            written = self.write(text) => written,
            seen = seen => seen.map(|_| ()),
        }
    }

    /// Runs a command in an empty message field.
    pub(crate) async fn run(&self, command: &str) -> Result<(), Miss> {
        self.write_until(command, |look| !still_there(look, command))
            .await
    }

    /// Brings the cursor of the list `is_it` finds onto `goal`. Arrow keys go out together.
    async fn move_to(&self, goal: Goal<'_>, is_it: impl Fn(&List) -> bool) -> Result<List, Miss> {
        // A second round is only for a key that got lost.
        for _ in 0..3 {
            let list = self.list(&is_it).await?.ok_or(Miss::Gone)?;
            let distance = goal.distance(&list).ok_or(Miss::Stuck)?;
            if distance == 0 {
                return if goal.is_under(&list) {
                    Ok(list)
                } else {
                    Err(Miss::Stuck)
                };
            }
            let key = match (list.across, distance > 0) {
                (false, true) => "down",
                (false, false) => "up",
                (true, true) => "right",
                (true, false) => "left",
            };
            let steps = usize::try_from(distance.unsigned_abs().min(100)).unwrap_or(1);
            self.press(&vec![key; steps]).await?;
            let there = self
                .until(DRAWS_WITHIN, |_, look| match look {
                    Look::List(list) if is_it(list) && goal.is_under(list) => Some(list.clone()),
                    _ => None,
                })
                .await?;
            if let Some(list) = there {
                return Ok(list);
            }
        }
        Err(Miss::Stuck)
    }

    async fn list(&self, is_it: impl Fn(&List) -> bool) -> Result<Option<List>, Miss> {
        self.until(DRAWS_WITHIN, |_, look| match look {
            Look::List(list) if is_it(list) => Some(list.clone()),
            _ => None,
        })
        .await
    }

    /// Waits until the list is answered: something else is there, or it stays away. A screen that is drawn again shows
    /// nothing for a moment.
    async fn answered(&self, is_it: impl Fn(&List) -> bool) -> Result<bool, Miss> {
        let mut away_since = None;
        let gone = self
            .until(DRAWS_WITHIN, |_, look| match look {
                Look::List(list) if is_it(list) => {
                    away_since = None;
                    None
                }
                Look::Unknown { .. } => {
                    let since = *away_since.get_or_insert_with(Instant::now);
                    (since.elapsed() >= STAYS_AWAY_FOR).then_some(())
                }
                _ => Some(()),
            })
            .await
            // The key was pressed, so not to see more does not mean that nothing happened.
            .map_err(|_| Miss::Input(InputFailure::Unknown))?;
        Ok(gone.is_some())
    }

    /// Answers every question of a request from its record, one after the other.
    pub(crate) async fn answer_questions(
        &self,
        questions: &[AskQuestion],
        replies: &[Reply],
    ) -> Result<(), Miss> {
        if let Some(key) = self.adapter.keys.focus {
            let shown = match self.look().await? {
                Look::List(list) => questions.iter().any(|ask| asks(&list, &ask.question)),
                _ => false,
            };
            if !shown {
                self.press(&[key]).await?;
            }
        }
        for (at, question) in questions.iter().enumerate() {
            let is_it = |list: &List| asks(list, &question.question);
            if self.list(is_it).await?.is_none() {
                return Err(if at == 0 { Miss::Gone } else { Miss::Stuck });
            }
            let reply = replies.get(at).ok_or(Miss::Stuck)?;
            self.answer_question(question, reply, &is_it).await?;
            if !self.answered(is_it).await? {
                return Err(Miss::Stuck);
            }
        }
        // Some agents show the answers once more, to be sent.
        let look = self.look().await?;
        if let Look::Panel { keys, .. } = &look
            && keys
                .iter()
                .any(|hint| hint.key == "enter" && hint.words == "submit")
        {
            return self.press_and_see(&["enter"]).await;
        }
        if let Look::List(list) = look
            && go_on_row(&list).is_some()
        {
            let review = |list: &List| go_on_row(list).is_some();
            self.move_to(Goal::GoOn(0), review).await?;
            self.press(&["enter"]).await?;
            if !self.answered(review).await? {
                return Err(Miss::Stuck);
            }
        }
        Ok(())
    }

    async fn answer_question(
        &self,
        question: &AskQuestion,
        reply: &Reply,
        is_it: &impl Fn(&List) -> bool,
    ) -> Result<(), Miss> {
        let count = question.options.len();
        if question.multiple {
            for (at, option) in question.options.iter().enumerate() {
                let wanted = reply.choices.contains(&at);
                let goal = Goal::Choice(at, &option.label);
                let list = self.list(is_it).await?.ok_or(Miss::Stuck)?;
                let row = list.rows.iter().find(|row| {
                    row.number.and_then(|number| usize::try_from(number).ok()) == Some(at + 1)
                });
                if row.map(|row| row.checked == Some(true)) == Some(wanted) {
                    continue;
                }
                let list = self.move_to(goal, is_it).await?;
                let ticked =
                    |list: &List| list.rows.get(list.at).and_then(|row| row.checked) == Some(true);
                if ticked(&list) == wanted {
                    continue;
                }
                self.press(&["space"]).await?;
                let done = self
                    .until(DRAWS_WITHIN, |_, look| match look {
                        Look::List(list) if goal.is_under(list) && ticked(list) == wanted => {
                            Some(())
                        }
                        _ => None,
                    })
                    .await?;
                if done.is_none() {
                    return Err(Miss::Stuck);
                }
            }
        }
        if !reply.text.is_empty() {
            self.write_own_words(&reply.text, count, is_it).await?;
            // With several choices the words are one more of them.
            let went_on = self.answered(is_it).await?;
            if went_on || !question.multiple {
                return Ok(());
            }
        } else if !question.multiple {
            let at = *reply.choices.first().ok_or(Miss::Stuck)?;
            let option = question.options.get(at).ok_or(Miss::Stuck)?;
            self.move_to(Goal::Choice(at, &option.label), is_it).await?;
            return self.press(&["enter"]).await;
        }
        let list = self.list(is_it).await?.ok_or(Miss::Stuck)?;
        if let Some(hint) = list
            .hints
            .iter()
            .find(|hint| hint.key == "right" && hint.words.eq_ignore_ascii_case("next"))
        {
            return self.press(&[&hint.key]).await;
        }
        if let Some(hint) = list.hints.iter().find(|hint| hint.key == "enter") {
            // Where it ticks a choice, `Tab` goes on (`OpenCode`).
            let key = if hint.words == "toggle" {
                "tab"
            } else {
                "enter"
            };
            return self.press(&[key]).await;
        }
        self.move_to(Goal::GoOn(count + 1), is_it).await?;
        self.press(&["enter"]).await
    }

    async fn write_own_words(
        &self,
        text: &str,
        choices: usize,
        is_it: &impl Fn(&List) -> bool,
    ) -> Result<(), Miss> {
        match self.adapter.keys.own_words {
            OwnWords::Anywhere => {}
            OwnWords::AfterChoices => {
                self.move_to(Goal::After(choices), is_it).await?;
            }
            OwnWords::OpensField => {
                self.move_to(Goal::After(choices), is_it).await?;
                self.press_and_see(&["enter"]).await?;
                let panel = |look: &Look| matches!(look, Look::Panel { .. });
                if panel(&self.look().await?) {
                    return self.write_until(text, |look| !panel(look)).await;
                }
                // shortcut: core's seconds pass before the next question, see what this field shows after Enter when
                // that gets common.
                return self.write(text).await;
            }
        }
        self.write_until(text, |look| !on_list(look, is_it)).await
    }

    /// Presses, and waits until the screen looks different.
    async fn press_and_see(&self, keys: &[&str]) -> Result<(), Miss> {
        let before = self.screen().await?.texts();
        self.press(keys).await?;
        let changed = self
            .until(DRAWS_WITHIN, |screen, _| {
                (screen.texts() != before).then_some(())
            })
            .await?;
        changed.ok_or(Miss::Stuck)
    }

    /// Answers a request that only the screen shows: takes one row, or refuses in own words.
    pub(crate) async fn answer_list(&self, asked: &List, reply: &Reply) -> Result<(), Miss> {
        let is_it = |list: &List| {
            list.command == asked.command
                && list.title == asked.title
                && list.rows.len() == asked.rows.len()
        };
        let at = if reply.text.is_empty() {
            let chosen = *reply.choices.first().ok_or(Miss::Stuck)?;
            let told = |at: &usize| asked.rows.get(*at).is_some_and(|row| !row.untold);
            (0..asked.rows.len())
                .filter(told)
                .nth(chosen)
                .ok_or(Miss::Stuck)?
        } else {
            refusal_row(asked).ok_or(Miss::Stuck)?
        };
        let words = &asked.rows.get(at).ok_or(Miss::Stuck)?.label;
        self.move_to(Goal::Choice(at, words), is_it).await?;
        if reply.text.is_empty() {
            self.press(&["enter"]).await?;
        } else {
            match self.adapter.keys.refusal {
                Refusal::Tab => {
                    self.press_and_see(&["tab"]).await?;
                    self.write_until(&reply.text, |look| !on_list(look, is_it))
                        .await?;
                }
                Refusal::Message => {
                    self.press(&["enter"]).await?;
                    let ready = self
                        .until(Duration::from_secs(5), |_, look| {
                            matches!(look, Look::Ready { draft: None, .. }).then_some(())
                        })
                        .await?;
                    ready.ok_or(Miss::Stuck)?;
                    let message = self.adapter.keys.ready_to_send(reply.text.clone());
                    return self.write(&message).await;
                }
            }
        }
        if self.answered(is_it).await? {
            Ok(())
        } else {
            Err(Miss::Stuck)
        }
    }

    /// Makes a change in the agent's own way. The message field must be empty.
    pub(crate) async fn change(&self, change: &Change) -> Result<(), Miss> {
        match change {
            Change::Type(command) => self.run(command).await,
            Change::Pick { command, row } => {
                let list = self.open_list(command).await?;
                let picked = async {
                    let at = list
                        .rows
                        .iter()
                        .position(|shown| shown.number.is_some() && shown.label == *row)
                        .ok_or(Miss::Gone)?;
                    self.move_to(Goal::Choice(at, row), |shown| {
                        shown.rows.len() == list.rows.len()
                    })
                    .await?;
                    self.press_and_see(&["s"]).await
                };
                self.or_leave(picked.await).await
            }
            Change::Slide { command, step } => {
                let scale = self.open_scale(command).await?;
                let slid = async {
                    let to = scale
                        .steps
                        .iter()
                        .position(|name| name == step)
                        .ok_or(Miss::Gone)?;
                    let key = if to > scale.at { "right" } else { "left" };
                    self.press(&vec![key; to.abs_diff(scale.at)]).await?;
                    let there = self
                        .until(DRAWS_WITHIN, |screen, _| {
                            read_scale(screen).filter(|scale| scale.at == to)
                        })
                        .await?;
                    there.ok_or(Miss::Stuck)?;
                    self.press_and_see(&["s"]).await
                };
                self.or_leave(slid.await).await
            }
        }
    }

    /// Reads the choices from the list or the scale that a command opens, and closes it again.
    pub(crate) async fn read_choices(&self, command: &str) -> Result<Vec<ChatChoice>, Miss> {
        self.run(command).await?;
        let choices = self
            .until(DRAWS_WITHIN, |screen, look| {
                if let Some(scale) = read_scale(screen) {
                    let choice = |(at, step): (usize, &String)| ChatChoice {
                        id: step.clone(),
                        label: crate::words::effort(step),
                        description: String::new(),
                        current: at == scale.at,
                    };
                    return Some(scale.steps.iter().enumerate().map(choice).collect());
                }
                let Look::List(list) = look else { return None };
                let choices = list
                    .rows
                    .iter()
                    .enumerate()
                    .filter(|(_, row)| row.number.is_some())
                    .map(|(at, row)| ChatChoice {
                        id: row.label.clone(),
                        label: row.label.clone(),
                        description: row.description.clone(),
                        current: at == list.at,
                    });
                Some(choices.collect::<Vec<_>>()).filter(|choices| !choices.is_empty())
            })
            .await?;
        self.leave().await?;
        choices.ok_or(Miss::Stuck)
    }

    async fn open_list(&self, command: &str) -> Result<List, Miss> {
        self.run(command).await?;
        let list = self
            .list(|list| list.rows.iter().any(|row| row.number.is_some()))
            .await?;
        if list.is_none() {
            self.leave().await?;
        }
        list.ok_or(Miss::Stuck)
    }

    async fn open_scale(&self, command: &str) -> Result<Scale, Miss> {
        self.run(command).await?;
        let scale = self
            .until(DRAWS_WITHIN, |screen, _| read_scale(screen))
            .await?;
        if scale.is_none() {
            self.leave().await?;
        }
        scale.ok_or(Miss::Stuck)
    }

    async fn or_leave(&self, done: Result<(), Miss>) -> Result<(), Miss> {
        if done.is_err() {
            self.leave().await?;
        }
        done
    }

    /// Closes what a command opened. Never sent to an open message field, where it would stop or
    /// rewind.
    async fn leave(&self) -> Result<(), Miss> {
        if !matches!(self.look().await?, Look::Ready { .. }) {
            self.press(&["esc"]).await?;
            self.until(DRAWS_WITHIN, |_, look| {
                matches!(look, Look::Ready { .. }).then_some(())
            })
            .await?;
        }
        Ok(())
    }
}

fn on_list(look: &Look, is_it: impl Fn(&List) -> bool) -> bool {
    matches!(look, Look::List(list) if is_it(list))
}

/// Whether a sent text still stands in the message field.
pub(crate) fn still_there(look: &Look, sent: &str) -> bool {
    let bare = |text: &str| -> String { text.chars().filter(|c| !c.is_whitespace()).collect() };
    let start: String = bare(sent).chars().take(24).collect();
    match look {
        Look::Ready {
            draft: Some(draft), ..
        } => {
            bare(draft).starts_with(&start)
                || draft.starts_with("[Pasted ")
                || draft.starts_with("[Image #")
        }
        _ => false,
    }
}

/// The row that refuses.
pub(crate) fn refusal_row(list: &List) -> Option<usize> {
    list.rows.iter().position(|row| {
        !["No", "Reject"].iter().all(|refuses| {
            row.label
                .strip_prefix(refuses)
                .is_none_or(|rest| rest.starts_with(char::is_alphanumeric))
        })
    })
}

/// Steps on a line, with a mark above the current one.
#[derive(Debug, PartialEq, Eq)]
struct Scale {
    steps: Vec<String>,
    at: usize,
}

fn read_scale(screen: &Screen) -> Option<Scale> {
    let texts = screen.texts();
    let row = texts.iter().rposition(|line| line.contains('\u{25b2}'))?;
    let mark = texts.get(row)?.chars().position(|c| c == '\u{25b2}')?;
    let names = texts.get(row + 1)?;
    let mut steps = Vec::new();
    let mut nearest = (usize::MAX, 0);
    let mut column = 0;
    for part in names.split(' ') {
        let width = part.chars().count();
        if width > 0 {
            // Twice the middle, so that it stays whole.
            let off = (2 * column + width).abs_diff(2 * mark + 1);
            nearest = nearest.min((off, steps.len()));
            steps.push(part.to_owned());
        }
        column += width + 1;
    }
    (steps.len() > 1).then_some(Scale {
        steps,
        at: nearest.1,
    })
}
