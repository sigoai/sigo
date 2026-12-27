use thiserror::Error;

/// Typed errors returned by `ShortcutsController` and `SigoShortcuts`.
#[derive(Debug, Error)]
pub enum ShortcutError {
    /// Keyboard preferences payload failed schema or size validation.
    #[error("invalid keyboard preferences: {0}")]
    InvalidPreferences(String),
    /// Palette memory or favorites payload failed validation.
    #[error("invalid palette storage payload: {0}")]
    InvalidPaletteData(String),
    /// Attempted to register an editor-protected key with `when: "always"` or a platform-reserved key.
    #[error("forbidden shortcut registration: {0}")]
    ForbiddenBinding(String),
    /// Failed to persist `0600` preferences to disk.
    #[error("failed to persist keyboard preferences: {0}")]
    Persistence(String),
    /// Downstream layout or terminal dispatch failed.
    #[error("shortcut action dispatch failed: {0}")]
    Dispatch(String),
}

impl From<std::io::Error> for ShortcutError {
    fn from(err: std::io::Error) -> Self {
        Self::Persistence(err.to_string())
    }
}
