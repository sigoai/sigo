//! Ownership and revocation of offline Files snapshots.

use super::{Arc, BTreeMap, BTreeSet, EnvironmentId, FilesProjection};
use tokio::sync::watch;

impl FilesProjection {
    /// Keeps tree snapshots only for the signed-in account and the Computers it can open.
    pub fn follow_access<A: Send + Sync + 'static, C: Send + Sync + 'static>(
        self: &Arc<Self>,
        mut account: watch::Receiver<A>,
        mut computers: watch::Receiver<C>,
        scope: fn(&A) -> AccountScope,
        directory: fn(&C) -> Directory,
    ) {
        if let Some(scope) = scope(&account.borrow_and_update()).key() {
            self.set_snapshot_scope(&scope);
        }
        let projection = Arc::clone(self);
        let shutdown = self.shutdown.clone();
        self.connector.spawn(Box::pin(async move {
            let mut known = BTreeMap::new();
            let mut pruned = false;
            loop {
                let now = directory(&computers.borrow_and_update());
                // A Computer can leave the account while Sigo is closed.
                pruned &= now.signed_in;
                if !pruned && let Some(kept) = account_computers(&now) {
                    projection.retain_environments(kept);
                    pruned = true;
                }
                for environment_id in lost_computers(&mut known, &now) {
                    projection.forget_environment(&environment_id);
                }
                let changed = tokio::select! {
                    biased;
                    () = shutdown.cancelled() => return,
                    changed = account.changed() => changed,
                    changed = computers.changed() => changed,
                };
                if changed.is_err() {
                    return;
                }
                if let Some(scope) = scope(&account.borrow_and_update()).key() {
                    projection.set_snapshot_scope(&scope);
                }
            }
        }));
    }
}

/// The account that owns the snapshots, or `None` while a sign-in is not decided.
pub enum AccountScope {
    Pending,
    SignedOut,
    SignedIn { origin: String, id: String },
}

impl AccountScope {
    fn key(self) -> Option<String> {
        match self {
            Self::Pending => None,
            Self::SignedOut => Some(String::from("signed-out")),
            Self::SignedIn { origin, id } => Some(format!("account {origin} {id}")),
        }
    }
}

pub struct Directory {
    pub signed_in: bool,
    pub listed: bool,
    pub computers: Vec<Computer>,
}

pub struct Computer {
    pub id: EnvironmentId,
    pub local: bool,
    pub refused: bool,
}

/// Every Computer whose snapshots may stay: those of the account and this one. `None` until the
/// account's list and this computer are both known.
fn account_computers(now: &Directory) -> Option<BTreeSet<EnvironmentId>> {
    let complete = now.listed && now.computers.iter().any(|computer| computer.local);
    complete.then(|| {
        let ids = now.computers.iter().map(|c| c.id.clone());
        ids.collect()
    })
}

/// Computers that began to refuse this device, or left the account, since the last call. `known`
/// holds whether each refuses it. A sign-out empties the list without taking access away.
fn lost_computers(
    known: &mut BTreeMap<EnvironmentId, bool>,
    now: &Directory,
) -> Vec<EnvironmentId> {
    let next: BTreeMap<EnvironmentId, bool> = now
        .computers
        .iter()
        .map(|computer| (computer.id.clone(), computer.refused))
        .collect();
    let refused = next
        .iter()
        .filter(|(id, refused)| **refused && known.get(*id) != Some(&true));
    let removed = known
        .iter()
        .filter(|(id, _)| now.signed_in && !next.contains_key(*id));
    let lost = refused.chain(removed).map(|(id, _)| id.clone()).collect();
    *known = next;
    lost
}

#[cfg(test)]
mod tests {
    use super::*;
    fn computer(id: &str, local: bool, refused: bool) -> Computer {
        Computer {
            id: id.parse().unwrap(),
            local,
            refused,
        }
    }

    #[test]
    fn a_refusing_or_removed_computer_is_lost_once_and_a_sign_out_loses_none() {
        let list = |signed_in: bool, computers: &[(&str, bool)]| Directory {
            signed_in,
            computers: computers
                .iter()
                .map(|(id, status)| computer(id, false, *status))
                .collect(),
            listed: true,
        };
        let mut known = BTreeMap::new();
        let mut lost = |now: Directory| {
            lost_computers(&mut known, &now)
                .into_iter()
                .map(EnvironmentId::into_inner)
                .collect::<Vec<_>>()
        };
        let online = [("a", false), ("b", false)];
        assert_eq!(lost(list(true, &online)), [""; 0]);
        let refused = [("a", true), ("b", false)];
        assert_eq!(lost(list(true, &refused)), ["a"]);
        assert_eq!(lost(list(true, &refused)), [""; 0]);
        assert_eq!(lost(list(true, &refused[..1])), ["b"]);
        assert_eq!(lost(list(false, &[])), [""; 0]);
    }

    #[test]
    fn snapshots_are_pruned_only_by_the_full_list_of_the_account() {
        let mut now = Directory {
            signed_in: true,
            computers: vec![computer("mac", true, false), computer("mini", false, false)],
            listed: false,
        };
        // At launch the snapshot already says signed in, and holds only what is known so far.
        assert_eq!(account_computers(&now), None);
        now.listed = true;
        let kept = BTreeSet::from([
            EnvironmentId::from_static("mac"),
            EnvironmentId::from_static("mini"),
        ]);
        assert_eq!(account_computers(&now), Some(kept));
        now.computers.remove(0);
        assert_eq!(account_computers(&now), None);
    }
}
