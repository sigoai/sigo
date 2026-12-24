//! Bracketed pastes in a lease's input. A program inside an open paste takes every key as pasted
//! text, so a lease that ends in the middle of one ends the paste too (ADR-0095).

const START: &[u8] = b"\x1b[200~";
pub(super) const END: &[u8] = b"\x1b[201~";

/// Whether the program is inside a paste, as far as the input of one lease tells.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Paste {
    /// The lease before this one may have left a paste open, for example when the Host daemon
    /// crashed. Only the client that pasted knows.
    Unknown,
    Open,
    Closed,
}

/// Follows the paste markers in one lease's input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PasteTracker {
    paste: Paste,
    /// The end of the last input: a marker can be split between two of them.
    tail: Vec<u8>,
}

impl PasteTracker {
    /// `closed`: no earlier lease left a paste open.
    pub(super) fn new(closed: bool) -> Self {
        Self {
            paste: if closed {
                Paste::Closed
            } else {
                Paste::Unknown
            },
            tail: Vec::new(),
        }
    }

    pub(super) fn is_open(&self) -> bool {
        self.paste == Paste::Open
    }

    /// Whether `data` only ends a paste that has ended already. A returning client sends it, and
    /// the program would show it as text.
    pub(super) fn is_needless_end(&self, data: &[u8]) -> bool {
        self.paste == Paste::Closed && data == END
    }

    pub(super) fn written(&mut self, data: &[u8]) {
        self.tail.extend_from_slice(data);
        let last = |marker: &[u8]| {
            self.tail
                .windows(marker.len())
                .rposition(|window| window == marker)
        };
        self.paste = match (last(START), last(END)) {
            (None, None) if self.is_open() => Paste::Open,
            (None, None) => Paste::Closed,
            (start, end) if start > end => Paste::Open,
            _ => Paste::Closed,
        };
        let kept = self.tail.len().min(START.len() - 1);
        self.tail.drain(..self.tail.len() - kept);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(inputs: &[&[u8]]) -> PasteTracker {
        let mut tracker = PasteTracker::new(true);
        for input in inputs {
            tracker.written(input);
        }
        tracker
    }

    #[test]
    fn a_paste_is_open_from_its_start_to_its_end_marker() {
        assert!(!after(&[b"a"]).is_open());
        assert!(after(&[b"\x1b[200~one"]).is_open());
        assert!(after(&[b"\x1b[200~one", b"two", b"\x1b[20"]).is_open());
        assert!(!after(&[b"\x1b[200~one\x1b[201~", b"b"]).is_open());
        assert!(after(&[b"\x1b[200~one\x1b[201~\x1b[200~two"]).is_open());
    }

    #[test]
    fn a_marker_can_be_split_anywhere() {
        for at in 1..START.len() {
            let (start, end) = (START.split_at(at), END.split_at(at));
            assert!(after(&[start.0, start.1]).is_open(), "start split at {at}");
            assert!(
                !after(&[START, b"text", end.0, end.1]).is_open(),
                "end split at {at}"
            );
        }
    }

    #[test]
    fn an_end_marker_is_needless_only_when_the_paste_is_known_to_be_closed() {
        assert!(PasteTracker::new(true).is_needless_end(END));
        assert!(!PasteTracker::new(false).is_needless_end(END));
        assert!(!after(&[START]).is_needless_end(END));
        assert!(after(&[START, END]).is_needless_end(END));
        assert!(!after(&[START, END]).is_needless_end(b"\x1b[201~x"));
    }
}
