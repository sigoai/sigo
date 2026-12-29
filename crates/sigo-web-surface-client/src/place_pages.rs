//! The Place that was in front and the page that Bots and Workspaces were each left on, so that the
//! app opens where it was left and the icons lead back (decision 0227). Ids only, one entry for each
//! Service and account; signed out has its own.
//!
//! Terminals has no page: the terminals in front stay in front while a page covers them.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sigo_types::{
    id::AccountId,
    page_route::{FIRST_BOT, Place, WORKSPACE_CONTENT},
};

use crate::routes::{bot_of_route, query_of_route};

const PLACE_PAGES_FILE: &str = "desktop-place-pages.json";
const PLACE_PAGES_VERSION: u32 = 1;
const MAX_ID_LENGTH: usize = 256;

/// Routes to return to. `None` where nothing was open yet.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacePages {
    pub bots: Option<String>,
    pub workspaces: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum PlacePage {
    Bots(String),
    Workspaces(String),
}

/// What to remember of a route. `None` for a dialog, a Bot that does not exist yet, and a page that
/// belongs to no Place.
fn place_page(route: &str) -> Option<PlacePage> {
    let value = |name: &str| {
        query_of_route(route, name)
            .filter(|value| !value.is_empty() && value.len() <= MAX_ID_LENGTH)
    };
    let route_of = |keys: &[&str]| {
        let kept = keys
            .iter()
            .filter_map(|&key| value(key).map(|value| (key, value)));
        let query = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(kept)
            .finish();
        format!("/?{query}")
    };
    if bot_of_route(route).is_some() {
        let bot = value("bot")?;
        value("env")?;
        let exists = bot != "new" && bot != FIRST_BOT && value("task").is_none();
        return exists.then(|| PlacePage::Bots(route_of(&["bot", "env"])));
    }
    if value("explainers").is_some() {
        return Some(PlacePage::Workspaces(route_of(&["explainers"])));
    }
    let workspace = value("workspaces")?;
    // The page picks one, or makes one.
    (!matches!(workspace.as_str(), "open" | "new"))
        .then(|| PlacePage::Workspaces(route_of(&[&["workspaces"], WORKSPACE_CONTENT].concat())))
}

/// The Place of a page. `None` for a page that belongs to none, as the computers.
fn place_of(route: &str) -> Option<Place> {
    let has = |name: &str| query_of_route(route, name).is_some();
    if has("bot") {
        Some(Place::Bots)
    } else {
        (has("workspaces") || has("explainers")).then_some(Place::Workspaces)
    }
}

/// The Workspace that a route shows, and whether its settings are open. The page changes the list of
/// Workspaces only where one of the two changes.
#[must_use]
pub fn workspace_of_route(route: &str) -> Option<(String, bool)> {
    let workspace = query_of_route(route, "workspaces")?;
    Some((
        workspace,
        query_of_route(route, "workspaceSettings").is_some(),
    ))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountPages {
    service: String,
    /// `None` while signed out.
    account: Option<AccountId>,
    /// The Place in front when the app was closed. `None` before the first one.
    last: Option<Place>,
    #[serde(flatten)]
    pages: PlacePages,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct PlacePagesStore(Vec<AccountPages>);

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    accounts: Vec<AccountPages>,
}

impl PlacePagesStore {
    pub(crate) fn load(data_dir: &Path) -> Self {
        let stored = std::fs::read_to_string(file(data_dir))
            .ok()
            .and_then(|raw| serde_json::from_str::<Stored>(&raw).ok())
            .filter(|stored| stored.version == PLACE_PAGES_VERSION);
        let mut accounts = stored.map(|stored| stored.accounts).unwrap_or_default();
        for AccountPages { pages, .. } in &mut accounts {
            pages.bots = pages
                .bots
                .take()
                .filter(|route| place_page(route) == Some(PlacePage::Bots(route.clone())));
            pages.workspaces = pages
                .workspaces
                .take()
                .filter(|route| place_page(route) == Some(PlacePage::Workspaces(route.clone())));
        }
        Self(accounts)
    }

    pub(crate) fn save(&self, data_dir: &Path) -> std::io::Result<()> {
        let content = serde_json::to_string(&Stored {
            version: PLACE_PAGES_VERSION,
            accounts: self.0.clone(),
        })?;
        std::fs::create_dir_all(data_dir)?;
        sigo_platform::private_file::write_private_file(
            &file(data_dir),
            format!("{content}\n").as_bytes(),
        )
    }

    fn of(&self, service: &str, account: Option<&AccountId>) -> Option<&AccountPages> {
        self.0
            .iter()
            .find(|it| it.service == service && it.account.as_ref() == account)
    }

    pub(crate) fn pages(&self, service: &str, account: Option<&AccountId>) -> PlacePages {
        self.of(service, account)
            .map(|it| it.pages.clone())
            .unwrap_or_default()
    }

    /// The Place that the app was left in: Bots at the first use.
    pub(crate) fn last(&self, service: &str, account: Option<&AccountId>) -> Place {
        self.of(service, account)
            .and_then(|it| it.last)
            .unwrap_or(Place::Bots)
    }

    /// Remembers what is in front: the page at `route`, or the terminals without one. Returns
    /// whether anything changed.
    pub(crate) fn visit(
        &mut self,
        service: &str,
        account: Option<&AccountId>,
        route: Option<&str>,
    ) -> bool {
        let Some(place) = route.map_or(Some(Place::Terminals), place_of) else {
            return false;
        };
        self.change(service, account, |it| {
            it.last = Some(place);
            match route.and_then(place_page) {
                Some(PlacePage::Bots(route)) => it.pages.bots = Some(route),
                Some(PlacePage::Workspaces(route)) => it.pages.workspaces = Some(route),
                None => {}
            }
        })
    }

    /// The page at `route` is gone, so nothing leads back to it, and home is Bots.
    pub(crate) fn forget_page(
        &mut self,
        service: &str,
        account: Option<&AccountId>,
        route: &str,
    ) -> bool {
        self.change(service, account, |it| {
            it.last = Some(Place::Bots);
            match place_of(route) {
                Some(Place::Bots) => it.pages.bots = None,
                Some(Place::Workspaces) => it.pages.workspaces = None,
                Some(Place::Terminals) | None => {}
            }
        })
    }

    fn change(
        &mut self,
        service: &str,
        account: Option<&AccountId>,
        apply: impl FnOnce(&mut AccountPages),
    ) -> bool {
        let known = self
            .0
            .iter_mut()
            .find(|it| it.service == service && it.account.as_ref() == account);
        if let Some(known) = known {
            let before = known.clone();
            apply(known);
            return *known != before;
        }
        let mut entry = AccountPages {
            service: service.to_owned(),
            account: account.cloned(),
            last: None,
            pages: PlacePages::default(),
        };
        apply(&mut entry);
        self.0.push(entry);
        true
    }

    /// The Bot that was open stays the one of Bots: signing in loses nothing.
    pub(crate) fn sign_in(&mut self, service: &str, account: &AccountId) -> bool {
        if self.of(service, Some(account)).is_some() {
            return false;
        }
        let Some(before) = self.of(service, None).cloned() else {
            return false;
        };
        self.0.push(AccountPages {
            account: Some(account.clone()),
            ..before
        });
        true
    }

    /// Signed out, nothing of the account stays on this device.
    pub(crate) fn sign_out(&mut self, account: &AccountId) -> bool {
        let before = self.0.len();
        self.0.retain(|it| it.account.as_ref() != Some(account));
        self.0.len() != before
    }
}

fn file(data_dir: &Path) -> PathBuf {
    data_dir.join(PLACE_PAGES_FILE)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SERVICE: &str = "https://api.sigo.sh";

    #[test]
    fn a_place_remembers_what_was_open_and_never_a_dialog() {
        let bots = |route: &str| Some(PlacePage::Bots(route.into()));
        let workspaces = |route: &str| Some(PlacePage::Workspaces(route.into()));
        for (route, kept) in [
            ("/?bot=iris&env=mac", bots("/?bot=iris&env=mac")),
            // Where the person is asked is no place to return to.
            (
                "/?bot=iris&env=mac&decision=c1&connectors=show",
                bots("/?bot=iris&env=mac"),
            ),
            ("/?bot=new&env=mac", None),
            ("/?bot=first&env=mac", None),
            ("/?bot=iris&env=mac&task=k1", None),
            ("/?bot=&env=mac&task=k1", None),
            ("/?bot=iris", None),
            (
                "/?workspaces=pay&tab=documents&document=d1&workspaceSettings=general",
                workspaces("/?workspaces=pay&tab=documents&document=d1"),
            ),
            (
                "/?workspaces=pay&task=PAY-1&taskComment=c1",
                workspaces("/?workspaces=pay&task=PAY-1"),
            ),
            ("/?workspaces=open", None),
            ("/?workspaces=new", None),
            ("/?explainers=e1", workspaces("/?explainers=e1")),
            ("/?request=r1", None),
            ("/?connector=c1&env=mac", None),
            ("/", None),
        ] {
            assert_eq!(place_page(route), kept, "{route}");
        }
    }

    #[test]
    fn the_pages_of_the_shared_table() {
        let table: serde_json::Value = serde_json::from_str(include_str!(
            "../../../packages/golden-vectors/vectors/navigation/pages.json"
        ))
        .unwrap();
        assert_eq!(table["firstBot"], FIRST_BOT);
        assert_eq!(table["restored"], sigo_types::page_route::RESTORED);
        assert_eq!(
            table["workspaceContent"],
            serde_json::json!(WORKSPACE_CONTENT)
        );
        let routes = table["routes"].as_array().unwrap();
        assert_ne!(routes.len(), 0);
        for row in routes {
            let route = row["route"].as_str().unwrap();
            assert_eq!(serde_json::json!(place_of(route)), row["place"], "{route}");
            let kept = place_page(route).map(|page| match page {
                PlacePage::Bots(route) | PlacePage::Workspaces(route) => route,
            });
            assert_eq!(serde_json::json!(kept), row["kept"], "{route}");
        }
    }

    #[test]
    fn each_account_has_its_own_pages_and_signing_out_forgets_them() {
        let zoe = AccountId::from_static("zoe");
        let max = AccountId::from_static("max");
        let mut store = PlacePagesStore::default();
        assert!(store.visit(SERVICE, None, Some("/?bot=iris&env=mac")));
        assert!(!store.visit(SERVICE, None, Some("/?bot=iris&env=mac")));

        // Signing in keeps the Bot that was open.
        assert!(store.sign_in(SERVICE, &zoe));
        assert_eq!(
            store.pages(SERVICE, Some(&zoe)).bots.as_deref(),
            Some("/?bot=iris&env=mac")
        );
        assert!(store.visit(SERVICE, Some(&zoe), Some("/?workspaces=pay")));
        assert_eq!(store.pages(SERVICE, None).workspaces, None);
        assert_eq!(store.pages(SERVICE, Some(&max)), PlacePages::default());
        assert_eq!(
            store.pages("https://self.host", Some(&zoe)),
            PlacePages::default()
        );

        assert!(store.sign_out(&zoe));
        assert_eq!(store.pages(SERVICE, Some(&zoe)), PlacePages::default());
        assert!(store.pages(SERVICE, None).bots.is_some());
    }

    #[test]
    fn a_stored_route_is_checked_again_when_it_is_read() {
        let dir = std::env::temp_dir().join(format!("sigo-place-pages-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut store = PlacePagesStore::default();
        store.visit(SERVICE, None, Some("/?bot=iris&env=mac"));
        store.save(&dir).unwrap();
        assert_eq!(PlacePagesStore::load(&dir), store);

        let read = |content: &str| {
            std::fs::write(file(&dir), content).unwrap();
            PlacePagesStore::load(&dir).pages(SERVICE, None)
        };
        let swapped = r#"{"version":1,"accounts":[{"service":"https://api.sigo.sh","account":null,"last":"workspaces","bots":"/?settings=account","workspaces":"/?workspaces=pay"}]}"#;
        assert_eq!(
            read(swapped),
            PlacePages {
                bots: None,
                workspaces: Some("/?workspaces=pay".into())
            }
        );
        assert_eq!(
            read(r#"{"version":9,"accounts":[]}"#),
            PlacePages::default()
        );
        assert_eq!(read("not json"), PlacePages::default());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_place_in_front_is_remembered_and_the_first_one_is_bots() {
        let mut store = PlacePagesStore::default();
        assert_eq!(store.last(SERVICE, None), Place::Bots);
        assert!(store.visit(SERVICE, None, None));
        assert_eq!(store.last(SERVICE, None), Place::Terminals);
        assert!(!store.visit(SERVICE, None, None));
        // My computers belongs to no Place.
        assert!(!store.visit(SERVICE, None, Some("/")));
        assert_eq!(store.last(SERVICE, None), Place::Terminals);

        // The Bot that the first message makes has no page to return to, and its Place has.
        assert!(store.visit(SERVICE, None, Some("/?bot=first&env=mac")));
        assert_eq!(store.last(SERVICE, None), Place::Bots);
        assert_eq!(store.pages(SERVICE, None).bots, None);

        assert!(store.visit(SERVICE, None, Some("/?explainers=e1")));
        assert_eq!(store.last(SERVICE, None), Place::Workspaces);
        assert!(store.forget_page(SERVICE, None, "/?explainers=e1"));
        assert_eq!(store.last(SERVICE, None), Place::Bots);
        assert_eq!(store.pages(SERVICE, None), PlacePages::default());
    }

    #[test]
    fn a_route_says_which_workspace_it_shows() {
        let open = |route| workspace_of_route(route);
        assert_eq!(open("/?workspaces=pay"), Some(("pay".into(), false)));
        assert_eq!(
            open("/?workspaces=pay&workspaceSettings=general"),
            Some(("pay".into(), true))
        );
        assert_eq!(open("/?bot=iris&env=mac"), None);
    }
}
