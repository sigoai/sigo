use std::sync::Arc;

/// Native menus may use stable commands, role names or the item label as a key.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct MenuItemId(Arc<str>);

impl std::str::FromStr for MenuItemId {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.trim().is_empty() {
            return Err("Invalid menu identifier. Reopen the menu and try again.");
        }
        Ok(Self(Arc::from(value)))
    }
}

impl AsRef<str> for MenuItemId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl MenuItemId {
    #[must_use]
    pub fn from_static(value: &'static str) -> Self {
        debug_assert_ne!(value.trim(), "");
        Self(Arc::from(value))
    }
}
