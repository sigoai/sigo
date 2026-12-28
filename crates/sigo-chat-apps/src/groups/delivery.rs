use crate::{
    Connection, Context, Delivered, Error, Result,
    groups::GroupReply,
    ids::{ChatId, EventId, MessageId, ThreadId},
    platform::{Outbound, Part, SendKey},
};
use rusqlite::params;
use sigo_types::id::{ConversationId, TurnId};
use tokio::time::Instant;

/// The details stay in Sigo, because they can name files or tools.
const UNFINISHED: &str = "I could not finish this. My owner can see why in Sigo.";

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
            .map_err(|_| Error::Unavailable)?;
        if *send_after > Instant::now() {
            return Err(Error::Unavailable);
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

    pub(crate) async fn flush_groups(&self, connection: &Connection) -> Result<bool> {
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
        let mut threads = std::collections::HashSet::new();
        for target in &targets {
            if threads.insert(&target.thread) {
                for line in self.host.proposals(&connection.bot, &target.thread).await? {
                    if let Some(origin) = targets
                        .iter()
                        .find(|t| t.turn == line.turn && t.thread == target.thread)
                    {
                        let sent = self
                            .group_send(
                                connection,
                                origin.message(
                                    &connection.platform.plain(&line.text),
                                    &SendKey::proposal(&line.id),
                                ),
                            )
                            .await?;
                        let key = target.thread.clone();
                        if let Some(id) = sent.as_ref().map(|sent| sent.id.clone()) {
                            self.store.sqlite.write_async(move |db| Ok(db.execute(
                            "INSERT OR IGNORE INTO chatapp_group_replies(thread,chat,message)
                            SELECT s.id,g.chat,?2 FROM chatapp_threads s JOIN chatapp_groups g ON g.id=s.group_id WHERE s.id=?1",
                            params![key.as_str(),id])?)).await?;
                        }
                        self.host
                            .confirm_proposal(&connection.bot, &target.thread, &line.id)
                            .await?;
                    }
                }
            }
            if !target.sent && !self.deliver_group(connection, target).await? {
                waiting = true;
            }
        }
        Ok(waiting)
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
