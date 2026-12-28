//! What people are called in a chat. No event of Lark says it.

use serde::Deserialize;

use super::{Session, api};
use crate::ids::{ChatId, PersonId};

/// A group can have thousands of members, and a name is not worth reading them all.
const PAGES: usize = 5;

impl Session {
    /// `None` when Lark does not tell, which it need not for a direct chat.
    pub(crate) async fn name_of(&self, chat: &ChatId, person: &PersonId) -> Option<String> {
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
            member_id: String,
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
            let answer = self.get(&path, &query).await.ok()?;
            let members: Members = api::data(&answer).ok()?;
            let mut items = members.items.into_iter();
            if let Some(member) = items.find(|member| member.member_id == person.as_ref()) {
                let name = member.name.split_whitespace().collect::<Vec<_>>().join(" ");
                return (!name.is_empty()).then(|| name.chars().take(80).collect());
            }
            if !members.has_more || members.page_token.is_empty() {
                return None;
            }
            page = members.page_token;
        }
        None
    }
}
