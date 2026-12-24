/// Modifier bitmask with the same bits as `GhosttyMods` (checked in `sigo-vt`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyMods(u16);

impl KeyMods {
    pub const NONE: Self = Self(0);
    pub const SHIFT: Self = Self(1);
    pub const CTRL: Self = Self(1 << 1);
    pub const ALT: Self = Self(1 << 2);
    pub const SUPER: Self = Self(1 << 3);
    pub const CAPS_LOCK: Self = Self(1 << 4);
    pub const NUM_LOCK: Self = Self(1 << 5);

    #[must_use]
    pub const fn from_bits(bits: u16) -> Self {
        Self(bits & 0x3f)
    }

    #[must_use]
    pub const fn bits(self) -> u16 {
        self.0
    }

    #[must_use]
    pub const fn union(self, other: Self) -> Self {
        Self((self.0 | other.0) & 0x3f)
    }

    #[must_use]
    pub const fn contains(self, other: Self) -> bool {
        (self.0 & other.0) == other.0
    }
}
