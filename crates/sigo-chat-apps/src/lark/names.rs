//! What people and groups are called. No message of Lark says it, so it is asked for and kept for a
//! while.

use std::{collections::HashMap, time::Duration};

use serde::Deserialize;
use tokio::time::Instant;

use super::{Session, api};
use crate::ids::{ChatId, PersonId};

/// A group can have thousands of members, and a name is not worth reading them all.
const PAGES: usize = 5;
/// How long a name counts. People and groups are seldom renamed.
const KEPT: Duration = Duration::from_secs(600);
/// How long Lark is not asked again for a name that it did not give.
const PAUSE: Duration = Duration::from_secs(60);
/// How long names may take before what needs them goes on without.
const PATIENCE: Duration = Duration::from_secs(3);

#[derive(Default)]
pub(super) struct Names {
    groups: HashMap<ChatId, Read<Option<String>>>,
    people: HashMap<ChatId, Read<HashMap<PersonId, String>>>,
}

struct Read<T> {
    value: T,
    at: Instant,
}

impl<T> Read<T> {
    fn new(value: T) -> Self {
        let at = Instant::now();
        Self { value, at }
    }

    /// Whether this is still the answer, given that it has the name or not.
    fn counts(&self, has: bool) -> bool {
        self.at.elapsed() < if has { KEPT } else { PAUSE }
    }
}

/// On one line, and not longer than a name can be.
fn tidy(name: &str) -> Option<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then(|| name.chars().take(80).collect())
}

impl Session {
    /// What a group is called now. `None` when Lark does not tell.
    pub(crate) async fn group_name(&self, chat: &ChatId) -> Option<String> {
        let mut names = self.names.lock().await;
        if let Some(read) = names.groups.get(chat)
            && read.counts(read.value.is_some())
        {
            return read.value.clone();
        }
        let name = tokio::time::timeout(PATIENCE, self.read_group_name(chat));
        let name = name.await.ok().flatten();
        names.groups.insert(chat.clone(), Read::new(name.clone()));
        name
    }

    async fn read_group_name(&self, chat: &ChatId) -> Option<String> {
        #[derive(Deserialize)]
        struct Chat {
            #[serde(default)]
            name: String,
        }
        let path = format!("/open-apis/im/v1/chats/{}", chat.as_ref());
        let answer = self.get(&path, &[]).await.ok()?;
        tidy(&api::data::<Chat>(&answer).ok()?.name)
    }

    /// `None` when Lark does not tell, which it need not for a direct chat.
    pub(crate) async fn name_of(&self, chat: &ChatId, person: &PersonId) -> Option<String> {
        let mut names = self.names.lock().await;
        if let Some(read) = names.people.get(chat) {
            let name = read.value.get(person);
            if read.counts(name.is_some()) {
                return name.cloned();
            }
        }
        let mut people = HashMap::new();
        // What was read before the time was up counts.
        let _ = tokio::time::timeout(PATIENCE, self.read_people(chat, &mut people)).await;
        let name = people.get(person).cloned();
        names.people.insert(chat.clone(), Read::new(people));
        name
    }

    async fn read_people(&self, chat: &ChatId, people: &mut HashMap<PersonId, String>) {
        #[derive(Deserialize)]
        struct Members {
            #[serde(default)]
            items: Vec<Member>,
            #[serde(default)]
            has_more: bool,
            #[serde(default)]
            page_token: String,
        }
        #[derive(Deserialize)]
        struct Member {
            member_id: PersonId,
            #[serde(default)]
            name: String,
        }
        let path = format!("/open-apis/im/v1/chats/{}/members", chat.as_ref());
        let mut page = String::new();
        for _ in 0..PAGES {
            let mut query = vec![("member_id_type", "open_id"), ("page_size", "100")];
            if !page.is_empty() {
                query.push(("page_token", &page));
            }
            let Ok(answer) = self.get(&path, &query).await else {
                return;
            };
            let Ok(members) = api::data::<Members>(&answer) else {
                return;
            };
            for Member { member_id, name } in members.items {
                if let Some(name) = tidy(&name) {
                    people.insert(member_id, name);
                }
            }
            if !members.has_more || members.page_token.is_empty() {
                return;
            }
            page = members.page_token;
        }
    }
}
