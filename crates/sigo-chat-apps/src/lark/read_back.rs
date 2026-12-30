//! Reads the direct chat again after an interruption. Lark sends what was missed only with its next
//! repeat, which can be minutes or hours away.
//!
//! A message has the same key here as in its event, so it does not matter which of them is first.

use std::time::Duration;

use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;

use super::{
    Session,
    api::{self, Call, Failure},
    inbound::{self, ListedThread},
    message::MESSAGES,
    receive::Seen,
};
use crate::{
    Connection, Context, Error, Result, backoff::Backoff, ids::ChatId, inbox::DIRECT_AGE_MS,
    store::Owner,
};

const FIRST_RETRY: Duration = Duration::from_secs(1);
const LONGEST_RETRY: Duration = Duration::from_secs(60);

#[derive(Clone, Copy)]
enum Place<'a> {
    Chat(&'a ChatId),
    /// Lark lists a chat without the replies in its threads.
    Thread(&'a ListedThread),
}

#[derive(Deserialize)]
struct Listing {
    items: Option<Vec<Value>>,
    #[serde(default)]
    has_more: bool,
    page_token: Option<String>,
}

impl Session {
    /// Accepts what the owner wrote while nobody listened, oldest first. A page that fails is
    /// asked for again as long as the connection lives. An error ends the connection.
    pub(super) async fn read_back(
        &self,
        context: &Context,
        connection: &Connection,
        seen: &Seen,
    ) -> Result<()> {
        let Some(owner) = context.store.owner(connection.id.clone()).await? else {
            return Ok(());
        };
        let to = (context, connection, seen);
        let mut threads = Vec::new();
        self.read_place(to, &owner, Place::Chat(&owner.chat), &mut threads)
            .await?;
        for thread in &threads {
            // The replies are listed without threads of their own. Each goes to the topic that it
            // is in, as its event would.
            self.read_place(to, &owner, Place::Thread(thread), &mut Vec::new())
                .await?;
        }
        Ok(())
    }

    async fn read_place(
        &self,
        to: (&Context, &Connection, &Seen),
        owner: &Owner,
        place: Place<'_>,
        threads: &mut Vec<ListedThread>,
    ) -> Result<()> {
        // What is too old, or from before the pairing, is turned away like any other message.
        let since_ms = owner
            .since_ms
            .max(to.0.clock.now().0.saturating_sub(DIRECT_AGE_MS));
        let mut token = String::new();
        let mut retry = Backoff::new(FIRST_RETRY, LONGEST_RETRY);
        loop {
            let wait = match self.page(place, since_ms, &token).await {
                Ok(page) => {
                    let items = page.items.unwrap_or_default();
                    let within = match place {
                        Place::Chat(_) => None,
                        Place::Thread(thread) => Some(thread),
                    };
                    if self.take_page(to, owner, items, within, threads).await? {
                        match page.page_token {
                            Some(next) if page.has_more && !next.is_empty() && next != token => {
                                token = next;
                                retry.reset();
                                continue;
                            }
                            _ => return Ok(()),
                        }
                    }
                    retry.wait()
                }
                Err(Failure::Core(error)) if error.ends_connection() => return Err(error),
                Err(Failure::Core(Error::RateLimited(wait))) => wait,
                Err(Failure::Core(_) | Failure::StaleToken | Failure::WordsRefused) => retry.wait(),
                // A token for the next page does not live for ever.
                Err(Failure::Refused(_)) if !token.is_empty() => {
                    token.clear();
                    retry.wait()
                }
                // The app may not read this. What was missed then comes with Lark's repeats.
                Err(Failure::NotPermitted | Failure::Refused(_)) => return Ok(()),
            };
            tokio::time::sleep(wait).await;
        }
    }

    async fn page(
        &self,
        place: Place<'_>,
        since_ms: i64,
        token: &str,
    ) -> std::result::Result<Listing, Failure> {
        let since = since_ms.div_euclid(1_000).to_string();
        let mut query = vec![("sort_type", "ByCreateTimeAsc"), ("page_size", "50")];
        match place {
            Place::Chat(chat) => query.extend([
                ("container_id_type", "chat"),
                ("container_id", chat.as_ref()),
                // In seconds, unlike every other time here. Lark takes none for a thread.
                ("start_time", &since),
            ]),
            Place::Thread(thread) => query.extend([
                ("container_id_type", "thread"),
                ("container_id", thread.id.as_ref()),
            ]),
        }
        if !token.is_empty() {
            query.push(("page_token", token));
        }
        let call = Call::new(Method::GET, MESSAGES).query(&query);
        api::data(&self.call(call).await?)
    }

    /// `false` when something could not be stored, so that the page is needed again.
    async fn take_page(
        &self,
        (context, connection, seen): (&Context, &Connection, &Seen),
        owner: &Owner,
        items: Vec<Value>,
        within: Option<&ListedThread>,
        threads: &mut Vec<ListedThread>,
    ) -> Result<bool> {
        for item in items {
            // What cannot be read holds up nothing.
            let Some(item) = inbound::read_listed(item, owner, within) else {
                continue;
            };
            if let Some(thread) = item.began
                && !threads.contains(&thread)
            {
                threads.push(thread);
            }
            let Some(message) = item.message else {
                continue;
            };
            match self.pass_on(context, connection, seen, message).await {
                Ok(()) => {}
                Err(Error::Missing) => return Err(Error::Missing),
                Err(_) => return Ok(false),
            }
        }
        Ok(true)
    }
}
