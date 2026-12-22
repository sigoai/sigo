//! A partial update to one field of a stored record.

/// One field of a partial update: leave the stored value, or replace it.
///
/// For a nullable field `T` is an `Option`, so `Patch::Set(None)` clears the field.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Patch<T> {
    /// Leave the stored value unchanged.
    #[default]
    Keep,
    /// Replace the stored value.
    Set(T),
}

impl<T> Patch<T> {
    /// Returns the replacement value, if any.
    pub fn as_set(&self) -> Option<&T> {
        match self {
            Self::Keep => None,
            Self::Set(value) => Some(value),
        }
    }

    /// Returns `true` when the field is replaced.
    pub fn is_set(&self) -> bool {
        matches!(self, Self::Set(_))
    }
}
