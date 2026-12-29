//! Whether the person holds Command alone, for the numbers on the tabs (design decision 0232).

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use tokio::sync::watch;

/// Publishes 0 while Command is not held alone, and otherwise a number that changes with every
/// key pressed during the hold, so the view can wait for a pause.
#[derive(Clone, Debug)]
pub(crate) struct CommandHold(Arc<Inner>);

#[derive(Debug)]
struct Inner {
    hold: watch::Sender<u32>,
    /// Never goes back, so a release and a new hold in one frame still differ.
    count: AtomicU32,
}

impl CommandHold {
    pub(crate) fn new() -> Self {
        Self(Arc::new(Inner {
            hold: watch::Sender::new(0),
            count: AtomicU32::new(0),
        }))
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<u32> {
        self.0.hold.subscribe()
    }

    /// Ends the hold when the window goes behind: the release of the key goes to another one.
    pub(crate) async fn end_behind(self, mut in_front: watch::Receiver<bool>) {
        while in_front.changed().await.is_ok() {
            if !*in_front.borrow_and_update() {
                self.set_held(false);
            }
        }
    }

    /// The modifier keys changed.
    pub(crate) fn set_held(&self, held: bool) {
        if !held {
            self.0
                .hold
                .send_if_modified(|hold| std::mem::take(hold) != 0);
        } else if *self.0.hold.borrow() == 0 {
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
}
