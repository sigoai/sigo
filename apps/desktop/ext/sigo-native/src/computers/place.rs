//! Whether this Computer has its place in the Account (ADR-0100, design decision 0190).
//!
//! The Service keeps one link per computer. Two running Sigos on one computer ask the person which
//! one stays, and only on that computer.

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::LinkAccountResult;
use sigo_service_client::environment_origin::{EnvironmentOrigin, ReportedEnvironmentOrigin};
use sigo_service_client::environments::{AccountEnvironment, ActiveComputer};
use sigo_types::id::EnvironmentId;

/// The link of the local daemon with the Service that this app uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LocalLink {
    Missing,
    Linked,
    /// Another Sigo took its place, and it links again only when the person says so.
    Superseded,
}

/// What a refresh does about the place of this Computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PlaceStep {
    /// It is in the Account.
    Listed,
    /// Another Sigo took its place, and only the person takes it back.
    Replaced,
    /// Only the Service knows whether another Sigo took its place: the daemon hears about that when
    /// it reaches the Relay again.
    AskService,
    /// The person was asked, and the place still belongs to the other one.
    Wait,
    Link,
}

/// What the Service answered when the local daemon asked for a link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum LinkAnswer {
    Linked,
    /// Another running Sigo has the place, and the link did not name it.
    Occupied(OtherSigo),
    Full,
    /// No daemon, no network, or a refusal that no choice of the person changes.
    Failed,
}

impl From<LinkAccountResult> for LinkAnswer {
    fn from(result: LinkAccountResult) -> Self {
        // `linked_account_id` is no answer: it also names a link from before this attempt.
        match (result.login_state.as_deref(), result.active_computer) {
            (Some("linked"), _) => Self::Linked,
            (Some("computer_active"), Some(other)) => Self::Occupied(other.into()),
            (Some("quota_reached"), _) => Self::Full,
            _ => Self::Failed,
        }
    }
}

/// The question that Settings > Devices asks on this Computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ComputerConflictSnapshot {
    /// `"listedTwice"` | `"notInAccount"`
    pub kind: String,
    /// Name and link generation of the other Sigo. Empty when it left the Account in the meantime.
    pub other_name: String,
    pub other_generation: String,
    pub other_online: bool,
    /// This Computer was in the Account until the other one took its place.
    pub replaced: bool,
    /// Signing in on this Computer found it.
    pub at_sign_in: bool,
}

/// How an attempt to give this Computer its place ended.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TakePlaceResult {
    /// `"done"` | `"changed"` (another link has the place now, and it is named here) | `"full"` (the
    /// Account has no room) | `"failed"`
    pub outcome: String,
    pub other_name: String,
    pub other_generation: String,
}

impl TakePlaceResult {
    pub(super) fn new(outcome: &str) -> Self {
        Self {
            outcome: outcome.to_owned(),
            ..Self::default()
        }
    }

    pub(super) fn changed(other: OtherSigo) -> Self {
        Self {
            outcome: "changed".to_owned(),
            other_name: other.name,
            other_generation: other.generation,
        }
    }
}

/// Another Sigo on this computer that is linked to the same Account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct OtherSigo {
    name: String,
    generation: String,
    online: bool,
}

impl From<&AccountEnvironment> for OtherSigo {
    fn from(environment: &AccountEnvironment) -> Self {
        Self {
            name: environment.name.clone(),
            generation: environment.generation.clone().unwrap_or_default(),
            online: environment.online,
        }
    }
}

impl From<ActiveComputer> for OtherSigo {
    fn from(computer: ActiveComputer) -> Self {
        Self {
            name: computer.name,
            generation: computer.generation,
            online: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum PlaceConflict {
    /// Both are in the Account.
    ListedTwice(OtherSigo),
    /// The place belongs to `other`, or did until it left the Account.
    NotInAccount {
        other: Option<OtherSigo>,
        replaced: bool,
    },
}

impl PlaceConflict {
    /// The other link of `own_id` in the Account's list, whichever of the two has the place.
    pub(super) fn listed_twice(
        listed: &[AccountEnvironment],
        own_id: &EnvironmentId,
    ) -> Option<Self> {
        let holder = listed
            .iter()
            .find(|entry| &entry.id == own_id)
            .and_then(|own| own.duplicate_of.as_ref());
        listed
            .iter()
            .find(|entry| Some(&entry.id) == holder || entry.duplicate_of.as_ref() == Some(own_id))
            .map(|other| Self::ListedTwice(other.into()))
    }

    /// This Computer lost its place. Its `origin` tells which link of the list has it now.
    pub(super) fn replaced(
        listed: &[AccountEnvironment],
        origin: Option<&ReportedEnvironmentOrigin>,
    ) -> Self {
        let other = listed.iter().find(|entry| {
            entry.duplicate_of.is_none()
                && origin.is_some_and(|own| is_same_place(own, entry.origin.as_ref()))
        });
        Self::NotInAccount {
            other: other.map(Into::into),
            replaced: true,
        }
    }

    /// The same question about the link that has the place now.
    fn about(&self, other: OtherSigo) -> Self {
        match self {
            Self::ListedTwice(_) => Self::ListedTwice(other),
            Self::NotInAccount { replaced, .. } => Self::NotInAccount {
                other: Some(other),
                replaced: *replaced,
            },
        }
    }
}

fn is_same_place(own: &ReportedEnvironmentOrigin, listed: Option<&EnvironmentOrigin>) -> bool {
    match (own, listed) {
        (
            ReportedEnvironmentOrigin::Installed { host_key },
            Some(EnvironmentOrigin::Installed { host_key: other }),
        ) => host_key == other,
        (
            ReportedEnvironmentOrigin::Development { host_key, label },
            Some(EnvironmentOrigin::Development {
                host_key: other,
                label: other_label,
            }),
        ) => host_key == other && label == other_label,
        _ => false,
    }
}

/// What this app knows about the place of this Computer.
#[derive(Debug, Default)]
pub(super) struct AccountPlace {
    conflict: Option<PlaceConflict>,
    /// The person signed in here, and the Service has not answered for this Computer yet.
    signing_in: bool,
    at_sign_in: bool,
}

impl AccountPlace {
    pub(super) const fn begin_sign_in(&mut self) {
        self.signing_in = true;
    }

    pub(super) const fn is_signing_in(&self) -> bool {
        self.signing_in
    }

    /// What to do with this Computer, which is in the Account's list when `is_listed`.
    pub(super) fn next_step(
        &self,
        link: LocalLink,
        is_listed: bool,
        listed: &[AccountEnvironment],
    ) -> PlaceStep {
        match link {
            // Linking is a write on the Service, so repeating it on every refresh runs into its
            // rate limit.
            LocalLink::Linked if is_listed => PlaceStep::Listed,
            // Signing in asks for the place, also when another Sigo took it.
            _ if self.signing_in => PlaceStep::Link,
            LocalLink::Superseded => PlaceStep::Replaced,
            _ if self.is_still_taken(listed) => PlaceStep::Wait,
            LocalLink::Missing if is_listed => PlaceStep::Link,
            LocalLink::Missing | LocalLink::Linked => PlaceStep::AskService,
        }
    }

    /// The link that has the place of this Computer is still in the Account's list.
    pub(super) fn is_still_taken(&self, listed: &[AccountEnvironment]) -> bool {
        matches!(
            &self.conflict,
            Some(PlaceConflict::NotInAccount { other: Some(other), .. })
                if listed
                    .iter()
                    .any(|entry| entry.generation.as_ref() == Some(&other.generation))
        )
    }

    pub(super) fn sign_out(&mut self) {
        *self = Self::default();
    }

    /// The Service answered for this Computer.
    pub(super) fn settle(&mut self, conflict: Option<PlaceConflict>) {
        self.at_sign_in = conflict.is_some() && (self.at_sign_in || self.signing_in);
        self.signing_in = false;
        self.conflict = conflict;
    }

    /// The place belongs to another link than the one that the person was asked about.
    pub(super) fn ask_about(&mut self, other: OtherSigo) {
        self.conflict = self.conflict.as_ref().map(|conflict| conflict.about(other));
    }

    pub(super) fn to_snapshot(&self) -> Option<ComputerConflictSnapshot> {
        let (kind, other, replaced) = match self.conflict.as_ref()? {
            PlaceConflict::ListedTwice(other) => ("listedTwice", Some(other), false),
            PlaceConflict::NotInAccount { other, replaced } => {
                ("notInAccount", other.as_ref(), *replaced)
            }
        };
        Some(ComputerConflictSnapshot {
            kind: kind.to_owned(),
            other_name: other.map(|other| other.name.clone()).unwrap_or_default(),
            other_generation: other
                .map(|other| other.generation.clone())
                .unwrap_or_default(),
            other_online: other.is_some_and(|other| other.online),
            replaced,
            at_sign_in: self.at_sign_in,
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn listed(entries: &[Value]) -> Vec<AccountEnvironment> {
        entries
            .iter()
            .map(|entry| {
                let mut full = json!({
                    "publicKey": "key", "linkedAt": 1, "online": true,
                    "latencyMs": null, "lastSeenAt": null,
                });
                full.as_object_mut()
                    .unwrap()
                    .extend(entry.as_object().unwrap().clone());
                serde_json::from_value(full).unwrap()
            })
            .collect()
    }

    fn asked(conflict: Option<PlaceConflict>) -> Option<(String, String, String)> {
        let mut place = AccountPlace::default();
        place.settle(conflict);
        place
            .to_snapshot()
            .map(|asks| (asks.kind, asks.other_name, asks.other_generation))
    }

    #[test]
    fn a_failed_attempt_on_a_linked_computer_is_not_a_success() {
        let answer = |state: &str| {
            LinkAnswer::from(LinkAccountResult {
                linked_service: Some("https://api.example.com".to_owned()),
                linked_account_id: Some("account".parse().unwrap()),
                linked_account_name: None,
                login_state: Some(state.to_owned()),
                login_reason: None,
                active_computer: None,
            })
        };
        assert_eq!(answer("linked"), LinkAnswer::Linked);
        assert_eq!(answer("failed"), LinkAnswer::Failed);
        assert_eq!(answer("quota_reached"), LinkAnswer::Full);
    }

    #[test]
    fn both_computers_of_a_pair_name_the_other_one_and_a_third_asks_nothing() {
        let list = listed(&[
            json!({ "id": "first", "name": "MacBook Pro", "generation": "g1" }),
            json!({ "id": "second", "name": "MacBook Pro 2", "generation": "g2", "duplicateOf": "first" }),
            json!({ "id": "mini", "name": "Mac mini", "generation": "g3" }),
        ]);
        let twice = |id: &str| asked(PlaceConflict::listed_twice(&list, &id.parse().unwrap()));
        let question = |name: &str, generation: &str| {
            Some(("listedTwice".into(), name.into(), generation.into()))
        };
        assert_eq!(twice("first"), question("MacBook Pro 2", "g2"));
        assert_eq!(twice("second"), question("MacBook Pro", "g1"));
        assert_eq!(twice("mini"), None);
    }

    #[test]
    fn a_replaced_computer_names_the_one_with_its_place() {
        let development =
            |label| json!({ "kind": "development", "hostKey": "this-mac", "label": label });
        let list = listed(&[
            json!({ "id": "a", "name": "MacBook Pro (main)", "generation": "g1", "origin": development("main") }),
            json!({ "id": "b", "name": "MacBook Pro", "generation": "g2", "origin": { "kind": "installed", "hostKey": "this-mac" } }),
            json!({ "id": "c", "name": "Mac mini", "generation": "g3", "origin": { "kind": "installed", "hostKey": "mini" } }),
        ]);
        let own = |host_key: &str| ReportedEnvironmentOrigin::Installed {
            host_key: host_key.to_owned(),
        };
        let replaced = |origin| asked(Some(PlaceConflict::replaced(&list, Some(&origin))));
        assert_eq!(
            replaced(own("this-mac")),
            Some(("notInAccount".into(), "MacBook Pro".into(), "g2".into()))
        );
        assert_eq!(
            replaced(ReportedEnvironmentOrigin::Development {
                host_key: "this-mac".into(),
                label: "main".into(),
            }),
            Some((
                "notInAccount".into(),
                "MacBook Pro (main)".into(),
                "g1".into()
            ))
        );
        assert_eq!(
            asked(Some(PlaceConflict::replaced(&list, None))),
            Some(("notInAccount".into(), String::new(), String::new()))
        );
        // The other one was removed in the meantime.
        assert_eq!(
            replaced(own("gone")),
            Some(("notInAccount".into(), String::new(), String::new()))
        );
    }

    #[test]
    fn only_a_conflict_that_signing_in_found_opens_settings() {
        let conflict = || Some(PlaceConflict::replaced(&[], None));
        let at_sign_in = |place: &AccountPlace| place.to_snapshot().unwrap().at_sign_in;
        let mut place = AccountPlace::default();
        place.settle(conflict());
        assert!(!at_sign_in(&place));

        place.sign_out();
        assert_eq!(place.to_snapshot(), None);
        place.begin_sign_in();
        place.settle(conflict());
        assert!(at_sign_in(&place));
        // A later refresh is about the same conflict.
        place.settle(conflict());
        assert!(at_sign_in(&place));

        place.settle(None);
        place.settle(conflict());
        assert!(!at_sign_in(&place));
    }

    #[test]
    fn a_computer_never_links_again_before_it_knows_that_nobody_took_its_place() {
        let mut place = AccountPlace::default();
        // Its daemon was offline while another Sigo took the place, so it still says linked.
        assert_eq!(
            place.next_step(LocalLink::Linked, false, &[]),
            PlaceStep::AskService
        );
        assert_eq!(
            place.next_step(LocalLink::Missing, false, &[]),
            PlaceStep::AskService
        );
        assert_eq!(
            place.next_step(LocalLink::Superseded, false, &[]),
            PlaceStep::Replaced
        );
        assert_eq!(
            place.next_step(LocalLink::Linked, true, &[]),
            PlaceStep::Listed
        );
        place.begin_sign_in();
        assert_eq!(
            place.next_step(LocalLink::Superseded, false, &[]),
            PlaceStep::Link
        );
    }

    #[test]
    fn the_question_moves_to_the_link_that_has_the_place_now() {
        let mut place = AccountPlace::default();
        place.settle(Some(PlaceConflict::NotInAccount {
            other: None,
            replaced: true,
        }));
        place.ask_about(
            ActiveComputer {
                id: EnvironmentId::from_static("next"),
                name: "Studio".to_owned(),
                generation: "g9".to_owned(),
            }
            .into(),
        );
        let list = |generation| {
            listed(&[json!({ "id": "next", "name": "Studio", "generation": generation })])
        };
        assert!(place.is_still_taken(&list("g9")));
        assert!(!place.is_still_taken(&list("g10")));
        let asks = place.to_snapshot().unwrap();
        assert_eq!(asks.other_name, "Studio");
        assert_eq!(asks.other_generation, "g9");
        assert!(asks.replaced && asks.other_online);
    }
}
