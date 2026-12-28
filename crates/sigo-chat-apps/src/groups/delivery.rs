use crate::{
    Connection, Context, Delivered, Error, GroupReply, Result,
    backoff::Backoff,
    ids::{ChatId, EventId, MessageId, ThreadId},
    platform::{Outbound, Part, SendKey},
};
use rusqlite::params;
use sigo_types::id::{ConversationId, TurnId};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use tokio::time::Instant;

const FIRST_RETRY: Duration = Duration::from_millis(500);
const LONGEST_RETRY: Duration = Duration::from_secs(60);

/// The groups that the chat app failed to deliver to, each with its own next try, so that none of
/// them holds up another group or the direct chat.
#[derive(Default)]
pub(crate) struct Held(HashMap<ChatId, Retry>);

struct Retry {
    at: Instant,
    backoff: Backoff,
}

impl Held {
    /// Something is new, such as a connection, so everything is worth a try.
    pub(crate) fn try_now(&mut self) {
        self.0.clear();
    }

    fn holds(&self, chat: &ChatId) -> bool {
        self.0
            .get(chat)
            .is_some_and(|retry| retry.at > Instant::now())
    }

    fn failed(&mut self, chat: &ChatId) {
        let now = Instant::now();
        let retry = self.0.entry(chat.clone()).or_insert_with(|| Retry {
            at: now,
            backoff: Backoff::new(FIRST_RETRY, LONGEST_RETRY),
        });
        retry.at = now + retry.backoff.wait();
    }
}

/// The details stay in Sigo, because they can name files or tools.
pub(crate) const UNFINISHED: &str = "I could not finish this. My owner can see why in Sigo.";

struct Destination {
    chat: ChatId,
    chat_thread: Option<ThreadId>,
    /// The message to answer, while its chat still has it.
    answers: Option<MessageId>,
    thread: ConversationId,
    turn: TurnId,
    event: EventId,
    reply: Option<String>,
    parts: Option<String>,
    next: u32,
    sent: bool,
}

impl Destination {
    fn message<'a>(&'a self, part: &'a Part, key: &'a SendKey) -> Outbound<'a> {
        Outbound {
            chat: &self.chat,
            thread: self.chat_thread.as_ref(),
            reply: self.answers.as_ref(),
            part,
            key,
        }
    }
}

impl Context {
    /// `None` when the group will never take this message, which must not hold up the others.
    pub(super) async fn group_send<'a>(
        &self,
        connection: &'a Connection,
        message: Outbound<'_>,
    ) -> Result<Option<Delivered<'a>>> {
        // The group lock protects authorization. Never wait for a chat app's backoff while holding it.
        let mut send_after = connection
            .send_after
            .try_lock()
            .map_err(|_| Error::RateLimited(FIRST_RETRY))?;
        let now = Instant::now();
        if *send_after > now {
            return Err(Error::RateLimited(*send_after - now));
        }
        self.store.current(connection).await?;
        let sending = connection.sending.read().await;
        match connection
            .platform
            .send(&self.store, &connection.id, message)
            .await
        {
            Err(Error::Refused) => Ok(None),
            Err(Error::RateLimited(delay)) => {
                *send_after = Instant::now() + delay;
                Err(Error::RateLimited(delay))
            }
            result => result.map(|id| {
                Some(Delivered {
                    id,
                    _sending: sending,
                })
            }),
        }
    }

    /// `true` while something is still to come. An error is one of the whole account.
    pub(crate) async fn flush_groups(
        &self,
        connection: &Connection,
        held: &mut Held,
    ) -> Result<bool> {
        let _guard = self.groups.lock().await;
        let account = connection.id.clone();
        let targets = self
            .store
            .sqlite
            .read_async(move |db| {
                let mut query = db.prepare(
                    "SELECT g.chat,s.chat_thread,CASE WHEN t.original_chat=g.chat THEN t.message END,
                s.id,t.turn,t.event,t.parts,t.next_part,t.sent,t.reply
                FROM chatapp_groups g JOIN chatapp_threads s ON s.group_id=g.id
                JOIN chatapp_group_turns t ON t.thread=s.id
                WHERE g.account_id=?1 AND g.state='allowed' ORDER BY t.rowid",
                )?;
                Ok(query
                    .query_map([account], |r| {
                        Ok(Destination {
                            chat: r.get(0)?,
                            chat_thread: r.get(1)?,
                            answers: r.get(2)?,
                            thread: sigo_store::row_id(r, 3)?,
                            turn: sigo_store::row_id(r, 4)?,
                            event: r.get(5)?,
                            parts: r.get(6)?,
                            next: r.get(7)?,
                            sent: r.get(8)?,
                            reply: r.get(9)?,
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .await?;
        let mut waiting = false;
        let mut threads = HashSet::new();
        for target in &targets {
            if held.holds(&target.chat) {
                waiting = true;
                continue;
            }
            let first = threads.insert(&target.thread);
            match self.flush_target(connection, &targets, target, first).await {
                Ok(done) => {
                    waiting |= !done;
                    if done && !target.sent {
                        held.0.remove(&target.chat);
                    }
                }
                // The chat app answered, and the next group can fare better.
                Err(Error::Unavailable | Error::Http(_)) => {
                    held.failed(&target.chat);
                    waiting = true;
                }
                Err(error) => return Err(error),
            }
        }
        Ok(waiting)
    }

    /// Sends what is ready of one turn, and before the first of its thread the lines about proposed
    /// Tasks.
    async fn flush_target(
        &self,
        connection: &Connection,
        targets: &[Destination],
        target: &Destination,
        first: bool,
    ) -> Result<bool> {
        if first {
            self.flush_proposals(connection, targets, &target.thread)
                .await?;
        }
        Ok(target.sent || self.deliver_group(connection, target).await?)
    }

    async fn flush_proposals(
        &self,
        connection: &Connection,
        targets: &[Destination],
        thread: &ConversationId,
    ) -> Result<()> {
        for line in self.host.proposals(&connection.bot, thread).await? {
            let mut asked = targets.iter();
            let asked = asked.find(|t| t.turn == line.turn && t.thread == *thread);
            let Some(origin) = asked else {
                continue;
            };
            let part = connection.platform.plain(&line.text);
            let key = SendKey::proposal(&line.id);
            let message = origin.message(&part, &key);
            let sent = self.group_send(connection, message).await?;
            if let Some(id) = sent.as_ref().map(|sent| sent.id.clone()) {
                let key = thread.clone();
                self.store.sqlite.write_async(move |db| Ok(db.execute(
                    "INSERT OR IGNORE INTO chatapp_group_replies(thread,chat,message)
                    SELECT s.id,g.chat,?2 FROM chatapp_threads s JOIN chatapp_groups g ON g.id=s.group_id WHERE s.id=?1",
                    params![key.as_str(),id])?)).await?;
            }
            self.host
                .confirm_proposal(&connection.bot, thread, &line.id)
                .await?;
        }
        Ok(())
    }

    async fn deliver_group(&self, connection: &Connection, target: &Destination) -> Result<bool> {
        let thread = target.thread.clone();
        let event = target.event.clone();
        let parts: Vec<Part> = if let Some(parts) = &target.parts {
            serde_json::from_str(parts).map_err(|_| Error::Storage)?
        } else {
            let reply = match &target.reply {
                Some(text) => GroupReply::Replied(text.clone()),
                None => {
                    self.host
                        .group_reply(&connection.bot, &thread, &target.turn)
                        .await?
                }
            };
            let parts = match reply {
                GroupReply::Undecided | GroupReply::Replying => return Ok(false),
                GroupReply::Replied(text) if !text.is_empty() => connection.platform.render(&text),
                GroupReply::Replied(_) | GroupReply::Silent | GroupReply::Stopped => Vec::new(),
                GroupReply::Unfinished => vec![connection.platform.plain(UNFINISHED)],
            };
            let encoded = serde_json::to_string(&parts).map_err(|_| Error::Storage)?;
            let empty = parts.is_empty();
            let (key, event) = (thread.clone(), event.clone());
            self.store.sqlite.write_async(move|db|Ok(db.execute("UPDATE chatapp_group_turns SET reply=NULL,parts=?3,sent=?4 WHERE thread=?1 AND event=?2",
                params![key.as_str(),event,encoded,empty])?)).await?;
            parts
        };
        for (index, part) in parts.iter().enumerate().skip(target.next as usize) {
            let sending = SendKey::reply(&target.turn, index);
            let sent = self
                .group_send(connection, target.message(part, &sending))
                .await?;
            let (key, event) = (thread.clone(), event.clone());
            let last = sent.is_none() || index + 1 == parts.len();
            let id = sent.as_ref().map(|sent| sent.id.clone());
            self.store.sqlite.write_async(move|db|{
                let tx=db.transaction()?;
                if let Some(id)=id {
                tx.execute("INSERT INTO chatapp_group_replies(thread,chat,message)
                    SELECT s.id,g.chat,?2 FROM chatapp_threads s JOIN chatapp_groups g ON g.id=s.group_id WHERE s.id=?1",
                    params![key.as_str(),id])?;
                }
                tx.execute("UPDATE chatapp_group_turns SET next_part=?3,sent=?4 WHERE thread=?1 AND event=?2",
                    params![key.as_str(),event,i64::try_from(index+1).map_err(|_|rusqlite::Error::InvalidQuery)?,last])?;
                tx.commit()?;
                Ok(())
            }).await?;
            if last {
                break;
            }
        }
        Ok(true)
    }
}
