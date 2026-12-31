//! Whether the person holds Command alone, for the numbers on the tabs (design decision 0232), and
//! whether they pressed it twice, for the Pane overview (design decision 0261).

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::watch;

/// The longest press that is not a hold: after it, the tabs show their numbers.
const PRESS: Duration = Duration::from_millis(250);
/// The longest pause between the two presses.
const PAUSE: Duration = Duration::from_millis(300);

/// What the keyboard or the mouse did, as far as Command pressed twice is concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    /// Command went down, and no other modifier is.
    Down,
    /// No modifier is down any more.
    Up,
    /// Anything else: a key, a click or another modifier.
    Other,
}

/// How much of the double press has happened. Times are since any fixed moment.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum DoublePress {
    #[default]
    None,
    /// Command is down, for the second time after a quick first press.
    Down { at: Duration, second: bool },
    /// The first press is over.
    Once { at: Duration },
}

impl DoublePress {
    /// The next state, and whether this step completes the pair. That is when Command comes up, so a
    /// press followed at once by a shortcut never counts.
    fn after(self, step: Step, now: Duration) -> (Self, bool) {
        match (self, step) {
            // The other Command key, or a state that did not change.
            (Self::Once { at }, Step::Down) => {
                let second = now.saturating_sub(at) <= PAUSE;
                (Self::Down { at: now, second }, false)
            }
            (Self::None, Step::Down) => (
                Self::Down {
                    at: now,
                    second: false,
                },
                false,
            ),
            (Self::Down { at, second }, Step::Up) if now.saturating_sub(at) <= PRESS => {
                if second {
                    (Self::None, true)
                } else {
                    (Self::Once { at: now }, false)
                }
            }
            (Self::Down { .. }, Step::Down) | (Self::Once { .. }, Step::Up) => (self, false),
            _ => (Self::None, false),
        }
    }
}

/// Publishes 0 while Command is not held alone, and otherwise a number that changes with every
/// key pressed during the hold, so the view can wait for a pause.
#[derive(Clone, Debug)]
pub(crate) struct CommandHold(Arc<Inner>);

#[derive(Debug)]
struct Inner {
    hold: watch::Sender<u32>,
    /// Never goes back, so a release and a new hold in one frame still differ.
    count: AtomicU32,
    press: Mutex<DoublePress>,
    /// How often Command was pressed twice.
    double: watch::Sender<u32>,
}

impl CommandHold {
    pub(crate) fn new() -> Self {
        Self(Arc::new(Inner {
            hold: watch::Sender::new(0),
            count: AtomicU32::new(0),
            press: Mutex::default(),
            double: watch::Sender::new(0),
        }))
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<u32> {
        self.0.hold.subscribe()
    }

    /// A number that grows by one each time the person presses Command twice.
    pub(crate) fn subscribe_double(&self) -> watch::Receiver<u32> {
        self.0.double.subscribe()
    }

    /// Follows the presses of Command. `now` is the time of the event since any fixed moment.
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn step(&self, step: Step, now: Duration) {
        let mut press = self.0.press.lock().unwrap_or_else(PoisonError::into_inner);
        let (next, twice) = press.after(step, now);
        *press = next;
        drop(press);
        if twice {
            self.0
                .double
                .send_modify(|count| *count = count.wrapping_add(1));
        }
    }

    /// Ends the hold when the window goes behind: the release of the key goes to another one.
    pub(crate) async fn end_behind(self, mut in_front: watch::Receiver<bool>) {
        while in_front.changed().await.is_ok() {
            if !*in_front.borrow_and_update() {
                self.set_held(false);
                *self.0.press.lock().unwrap_or_else(PoisonError::into_inner) = DoublePress::None;
            }
        }
    }

    /// The modifier keys changed.
    pub(crate) fn set_held(&self, held: bool) {
        let current = &self.0.hold;
        if !held {
            current.send_if_modified(|hold| std::mem::take(hold) != 0);
        } else if *current.borrow() == 0 {
            self.publish_next();
        }
    }

    /// A key went down. Only macOS watches the keyboard.
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn key_pressed(&self) {
        if *self.0.hold.borrow() != 0 {
            self.publish_next();
        }
    }

    fn publish_next(&self) {
        let next = self.0.count.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        self.0.hold.send_replace(next.max(1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hold_changes_with_every_key_and_ends_with_the_release() {
        let hold = CommandHold::new();
        let seen = hold.subscribe();
        hold.key_pressed();
        assert_eq!(*seen.borrow(), 0);

        hold.set_held(true);
        let first = *seen.borrow();
        assert_ne!(first, 0);
        // The other Command key changes nothing.
        hold.set_held(true);
        assert_eq!(*seen.borrow(), first);
        hold.key_pressed();
        let second = *seen.borrow();
        assert_ne!(second, first);

        hold.set_held(false);
        assert_eq!(*seen.borrow(), 0);
        hold.set_held(true);
        assert!(![0, first, second].contains(&*seen.borrow()));
    }

    const MS: fn(u64) -> Duration = Duration::from_millis;

    /// Runs `steps` at their times and says how often Command was pressed twice.
    fn doubles(steps: &[(u64, Step)]) -> u32 {
        let hold = CommandHold::new();
        let seen = hold.subscribe_double();
        for (at, step) in steps {
            hold.step(*step, MS(*at));
        }
        let count = *seen.borrow();
        count
    }

    #[test]
    fn two_quick_presses_of_command_alone_count_once_the_second_is_over() {
        use Step::{Down, Up};
        assert_eq!(doubles(&[(0, Down), (80, Up), (200, Down)]), 0);
        assert_eq!(doubles(&[(0, Down), (80, Up), (200, Down), (280, Up)]), 1);
        // A third press belongs to nothing, and a fourth makes the next pair.
        let three = [
            (0, Down),
            (80, Up),
            (200, Down),
            (280, Up),
            (400, Down),
            (480, Up),
        ];
        assert_eq!(doubles(&three), 1);
        let four = [&three[..], &[(600, Down), (680, Up)]].concat();
        assert_eq!(doubles(&four), 2);
    }

    #[test]
    fn copy_and_paste_and_every_other_press_between_do_not_count() {
        use Step::{Down, Other, Up};
        // Command+C, Command+V.
        let copy_paste = [
            (0, Down),
            (40, Other),
            (90, Up),
            (180, Down),
            (220, Other),
            (260, Up),
        ];
        assert_eq!(doubles(&copy_paste), 0);
        // A press alone and then a shortcut, a shortcut and then a press alone.
        assert_eq!(
            doubles(&[(0, Down), (80, Up), (160, Down), (200, Other), (240, Up)]),
            0
        );
        assert_eq!(
            doubles(&[(0, Down), (40, Other), (80, Up), (160, Down), (240, Up)]),
            0
        );
        // A letter, a click or another modifier between the two.
        assert_eq!(
            doubles(&[(0, Down), (80, Up), (120, Other), (160, Down), (240, Up)]),
            0
        );
    }

    #[test]
    fn slow_presses_and_long_holds_do_not_count() {
        use Step::{Down, Up};
        assert_eq!(doubles(&[(0, Down), (80, Up), (700, Down), (780, Up)]), 0);
        // The numbers on the tabs were in view, so this was a hold.
        assert_eq!(doubles(&[(0, Down), (400, Up), (500, Down), (580, Up)]), 0);
        assert_eq!(doubles(&[(0, Down), (80, Up), (200, Down), (600, Up)]), 0);
        // The slow second press can start a pair of its own.
        assert_eq!(
            doubles(&[
                (0, Down),
                (80, Up),
                (700, Down),
                (780, Up),
                (900, Down),
                (980, Up)
            ]),
            1
        );
    }
}
