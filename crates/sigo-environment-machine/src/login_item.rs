//! Pure sans-IO login-item policy state machine (DP-020).
//!
//! By default, "Start in the background at login" follows account sign-in state (enabled on
//! sign-in, disabled on sign-out). Once the user explicitly toggles the switch in Settings,
//! the manual preference sticks across subsequent sign-out and sign-in cycles.

/// Whether login-item state tracks account sign-in automatically or respects a manual choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LoginItemPolicy {
    AutoFollow,
    ManualOverride,
}

/// Pure login-item state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LoginItemMachine {
    policy: LoginItemPolicy,
    enabled: bool,
}

impl Default for LoginItemMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl LoginItemMachine {
    /// Creates a new untouched login-item machine (disabled while signed out, auto-following).
    #[must_use]
    pub const fn new() -> Self {
        Self {
            policy: LoginItemPolicy::AutoFollow,
            enabled: false,
        }
    }

    /// Restores a previously persisted machine state.
    #[must_use]
    pub const fn from_persisted(policy: LoginItemPolicy, enabled: bool) -> Self {
        Self { policy, enabled }
    }

    #[must_use]
    pub const fn policy(&self) -> LoginItemPolicy {
        self.policy
    }

    #[must_use]
    pub const fn is_enabled(&self) -> bool {
        self.enabled
    }

    /// Updates login-item state when the Desktop account signs in; returns `true` if `enabled` changed.
    pub fn on_account_signed_in(&mut self) -> bool {
        if self.policy == LoginItemPolicy::AutoFollow && !self.enabled {
            self.enabled = true;
            return true;
        }
        false
    }

    /// Updates login-item state when the Desktop account signs out; returns `true` if `enabled` changed.
    pub fn on_account_signed_out(&mut self) -> bool {
        if self.policy == LoginItemPolicy::AutoFollow && self.enabled {
            self.enabled = false;
            return true;
        }
        false
    }

    /// Applies an explicit user toggle in Settings and switches permanently to `ManualOverride`.
    pub fn set_manual(&mut self, enabled: bool) -> bool {
        let changed = self.enabled != enabled || self.policy != LoginItemPolicy::ManualOverride;
        self.policy = LoginItemPolicy::ManualOverride;
        self.enabled = enabled;
        changed
    }

    /// Turns off launch-at-login as part of "Remove Sigo from this computer" (DP-007).
    pub fn on_remove_sigo(&mut self) -> bool {
        self.set_manual(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_follows_account_until_manual_override() {
        let mut m = LoginItemMachine::new();
        assert!(!m.is_enabled());
        assert_eq!(m.policy(), LoginItemPolicy::AutoFollow);

        assert!(m.on_account_signed_in());
        assert!(m.is_enabled());
        assert!(m.on_account_signed_out());
        assert!(!m.is_enabled());
        assert!(m.on_account_signed_in());
        assert!(m.is_enabled());

        // User manually disables it -> sticks across sign-out and sign-in.
        assert!(m.set_manual(false));
        assert!(!m.is_enabled());
        assert_eq!(m.policy(), LoginItemPolicy::ManualOverride);
        assert!(!m.on_account_signed_out());
        assert!(!m.on_account_signed_in());
        assert!(!m.is_enabled());

        // User manually enables it -> sticks across sign-out.
        assert!(m.set_manual(true));
        assert!(m.is_enabled());
        assert!(!m.on_account_signed_out());
        assert!(m.is_enabled());
    }
}
