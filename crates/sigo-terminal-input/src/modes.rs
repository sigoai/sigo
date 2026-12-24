//! What the program in the terminal asked for that changes how input is routed.

use crate::mouse::{MouseFormat, MouseTracking};

/// Packed DEC private mode bitfield matching `TRACKED_MODES` in `sigo_vt.zig`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TerminalModes(u32);

impl TerminalModes {
    /// Create from the raw bitmask reported in `info[INFO_MODES]`.
    pub const fn from_bits(bits: u32) -> Self {
        Self(bits)
    }

    /// Raw packed DEC mode bitmask.
    pub const fn bits(self) -> u32 {
        self.0
    }

    /// DEC 1 (DECCKM) alone.
    pub const CURSOR_KEYS: Self = Self(1 << 0);
    /// DEC 66 (DECNKM) alone.
    pub const KEYPAD: Self = Self(1 << 1);
    /// DEC 67 (DECBKM) alone.
    pub const BACKARROW: Self = Self(1 << 18);
    /// DEC 1035 alone.
    pub const IGNORE_KEYPAD_WITH_NUMLOCK: Self = Self(1 << 19);
    /// DEC 1036 alone.
    pub const ALT_ESC_PREFIX: Self = Self(1 << 20);

    /// Modes set in either `self` or `other`.
    #[must_use]
    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    const fn has_bit(self, index: u32) -> bool {
        (self.0 & (1u32 << index)) != 0
    }

    /// DEC 1: application cursor keys (DECCKM).
    pub const fn cursor_keys(self) -> bool {
        self.has_bit(0)
    }
    /// DEC 66: application keypad (DECNKM).
    pub const fn keypad(self) -> bool {
        self.has_bit(1)
    }
    /// DEC 2004: bracketed paste.
    pub const fn bracketed_paste(self) -> bool {
        self.has_bit(2)
    }
    /// DEC 1004: focus in/out events.
    pub const fn focus_events(self) -> bool {
        self.has_bit(10)
    }
    /// DEC 25: cursor visible (DECTCEM).
    pub const fn cursor_visible(self) -> bool {
        self.has_bit(11)
    }
    /// DEC 2026: synchronized output.
    pub const fn synchronized_output(self) -> bool {
        self.has_bit(13)
    }
    /// DEC 7: auto-wrap (DECAWM).
    pub const fn auto_wrap(self) -> bool {
        self.has_bit(14)
    }
    /// DEC 6: origin mode (DECOM).
    pub const fn origin(self) -> bool {
        self.has_bit(15)
    }
    /// DEC 67: backarrow key mode (DECBKM).
    pub const fn backarrow(self) -> bool {
        self.has_bit(18)
    }
    /// DEC 1035: ignore keypad with numlock.
    pub const fn ignore_keypad_with_numlock(self) -> bool {
        self.has_bit(19)
    }
    /// DEC 1036: Alt sends ESC prefix.
    pub const fn alt_esc_prefix(self) -> bool {
        self.has_bit(20)
    }
    /// DEC 1007: alternate scroll. On the alternate screen without mouse reporting, the wheel
    /// sends cursor keys. Ghostty enables it by default.
    pub const fn alternate_scroll(self) -> bool {
        self.has_bit(21)
    }

    /// Active mouse tracking mode decoded from DEC modes 9/1000/1002/1003.
    pub const fn mouse_tracking(self) -> MouseTracking {
        if self.has_bit(6) {
            MouseTracking::Any
        } else if self.has_bit(5) {
            MouseTracking::Button
        } else if self.has_bit(4) {
            MouseTracking::Normal
        } else if self.has_bit(3) {
            MouseTracking::X10
        } else {
            MouseTracking::None
        }
    }

    /// Active mouse coordinate encoding format decoded from DEC modes 1005/1006/1015/1016.
    pub const fn mouse_format(self) -> MouseFormat {
        if self.has_bit(12) {
            MouseFormat::SgrPixels
        } else if self.has_bit(8) {
            MouseFormat::Sgr
        } else if self.has_bit(9) {
            MouseFormat::Urxvt
        } else if self.has_bit(7) {
            MouseFormat::Utf8
        } else {
            MouseFormat::X10
        }
    }
}

/// The program state that input depends on. It changes only when output is fed, so a client keeps the
/// latest one instead of reading the screen again for every event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct InputModes {
    pub modes: TerminalModes,
    pub alt_screen: bool,
    pub kitty_flags: u8,
}
