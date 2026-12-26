//! How much of its subscription an agent says is used, and the words for it (ADR-0102).

use serde_json::Value;
use sigo_protocol::chat::v1::{ChatLimitGroup, ChatLimitWindow, ChatLimits};

use crate::words;

/// One report of an agent, with every window it named.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Reading {
    pub at: i64,
    /// One without a name, unless the agent has limits for groups of models.
    pub groups: Vec<(String, Vec<Window>)>,
    /// The account goes on with paid credits when a window is used up.
    pub credits: bool,
    /// The agent does not report itself at all.
    pub from_another: bool,
    /// The session itself reported it. Not set when it may come from another one.
    pub own: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Window {
    pub minutes: u32,
    pub used: f64,
    /// Unix milliseconds; 0 when the agent did not say.
    pub resets_at: i64,
}

impl Window {
    /// Rounded down, so that only a used-up window reads 100; none once it was reset.
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to 0..=100 first"
    )]
    fn percent(&self, now: i64) -> Option<u32> {
        let known = self.used.is_finite() && (self.resets_at == 0 || self.resets_at > now);
        known.then(|| self.used.clamp(0.0, 100.0).floor() as u32)
    }

    fn name(&self) -> String {
        match self.minutes {
            10_080 => "This week".to_owned(),
            minutes if minutes > 0 && minutes.is_multiple_of(1440) => {
                words::plural((minutes / 1440) as usize, "day", "days")
            }
            minutes if minutes > 0 && minutes.is_multiple_of(60) => {
                words::plural((minutes / 60) as usize, "hour", "hours")
            }
            _ => "This plan".to_owned(),
        }
    }
}

pub(crate) fn to_chat(reading: &Reading, now: i64) -> ChatLimits {
    let fullest = reading
        .groups
        .iter()
        .flat_map(|(_, windows)| windows)
        .filter_map(|window| Some((window.percent(now)?, window)))
        .max_by_key(|(used, _)| *used);
    let line = match fullest {
        None => String::new(),
        Some((100, _)) if reading.credits => "On paid credits".to_owned(),
        Some((100, window)) => {
            let name = window.name();
            let verb = if name.ends_with('s') && !name.starts_with("This") {
                "are"
            } else {
                "is"
            };
            format!("{name} {verb} used up")
        }
        Some((used @ 80.., window)) => {
            format!("{used}% of {} used", window.name().replace("This", "this"))
        }
        Some((used, _)) => format!("{used}%"),
    };
    ChatLimits {
        groups: reading
            .groups
            .iter()
            .map(|(name, windows)| ChatLimitGroup {
                name: name.clone(),
                windows: windows
                    .iter()
                    .map(|window| {
                        let used_percent = window.percent(now);
                        ChatLimitWindow {
                            name: window.name(),
                            used_percent,
                            resets_at: window.resets_at,
                            paid_credits: reading.credits && used_percent == Some(100),
                        }
                    })
                    .collect(),
            })
            .collect(),
        reported_at: reading.at,
        from_another: reading.from_another,
        own: reading.own,
        line,
        used_percent: fullest.map(|(used, _)| used),
        used_up: !reading.credits && fullest.is_some_and(|(used, _)| used == 100),
    }
}

/// Unix seconds, whole or not, as milliseconds; 0 when there are none.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a float becomes an integer by saturating"
)]
pub(crate) fn seconds(value: Option<&Value>) -> i64 {
    value
        .and_then(Value::as_f64)
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
        .map_or(0, |seconds| (seconds * 1000.0).round() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reading(windows: &[(u32, f64, i64)], credits: bool) -> Reading {
        Reading {
            at: 1,
            groups: vec![(
                String::new(),
                windows
                    .iter()
                    .map(|&(minutes, used, resets_at)| Window {
                        minutes,
                        used,
                        resets_at,
                    })
                    .collect(),
            )],
            credits,
            from_another: false,
            own: true,
        }
    }

    #[test]
    fn the_line_is_about_the_fullest_window() {
        for (windows, credits, line, used_percent, used_up) in [
            (
                vec![(300, 28.9, 900), (10_080, 12.0, 900)],
                false,
                "28%",
                Some(28),
                false,
            ),
            (
                vec![(300, 5.0, 900), (10_080, 82.0, 900)],
                false,
                "82% of this week used",
                Some(82),
                false,
            ),
            (
                vec![(300, 91.0, 900)],
                false,
                "91% of 5 hours used",
                Some(91),
                false,
            ),
            (
                vec![(300, 99.9, 900)],
                false,
                "99% of 5 hours used",
                Some(99),
                false,
            ),
            (
                vec![(300, 100.0, 900)],
                false,
                "5 hours are used up",
                Some(100),
                true,
            ),
            (
                vec![(10_080, 100.0, 900)],
                false,
                "This week is used up",
                Some(100),
                true,
            ),
            (
                vec![(10_080, 100.0, 900)],
                true,
                "On paid credits",
                Some(100),
                false,
            ),
            // Its reset time has passed: nobody knows until the agent reports again.
            (vec![(300, 100.0, 400)], false, "", None, false),
        ] {
            let limits = to_chat(&reading(&windows, credits), 500);
            assert_eq!(
                (limits.line.as_str(), limits.used_percent, limits.used_up),
                (line, used_percent, used_up),
                "{windows:?}"
            );
        }
    }
}
