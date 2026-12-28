use crate::{
    Context, Error, Result,
    format::{self, Part},
    messages::Outbound,
    store::Connection,
};
use rusqlite::params;
use sigo_types::id::{ConversationId, TurnId};

struct Destination {
    chat: i64,
    topic: Option<i64>,
    reply: Option<i64>,
    thread: ConversationId,
    turn: TurnId,
    update: i64,
    parts: Option<String>,
    next: u32,
    sent: bool,
}

impl Context {
    pub(super) async fn group_send(
        &self,
        connection: &Connection,
        chat: i64,
        topic: Option<i64>,
        reply: Option<i64>,
        text: &str,
        entities: &[format::Entity],
    ) -> Result<i64> {
        let message = Outbound {
            recipient: chat,
            topic,
            reply,
            text,
            entities,
        };
        match self.send(connection, message).await {
            Err(Error::Migrated(new)) => {
                self.store.migrate(&connection.id, chat, new).await?;
                self.send(
                    connection,
                    Outbound {
                        recipient: new,
                        reply: None,
                        topic: None,
                        ..message
                    },
                )
                .await
            }
            result => result,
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
                    "SELECT g.chat,s.topic,CASE WHEN t.original_chat=g.chat THEN t.message END,
                s.id,t.turn,t.update_id,t.parts,t.next_part,t.sent
                FROM chatapp_groups g JOIN chatapp_threads s ON s.group_id=g.id
                JOIN chatapp_group_turns t ON t.thread=s.id
                WHERE g.account_id=?1 AND g.state='allowed' ORDER BY t.update_id",
                )?;
                Ok(query
                    .query_map([account], |r| {
                        Ok(Destination {
                            chat: r.get(0)?,
                            topic: r.get(1)?,
                            reply: r.get(2)?,
                            thread: sigo_store::row_id(r, 3)?,
                            turn: sigo_store::row_id(r, 4)?,
                            update: r.get(5)?,
                            parts: r.get(6)?,
                            next: r.get(7)?,
                            sent: r.get(8)?,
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
                                origin.chat,
                                origin.topic,
                                origin.reply,
                                &line.text,
                                &[],
                            )
                            .await?;
                        let key = target.thread.clone();
                        self.store.sqlite.write_async(move |db| Ok(db.execute(
                            "INSERT OR IGNORE INTO chatapp_group_replies(thread,chat,message)
                            SELECT s.id,g.chat,?2 FROM chatapp_threads s JOIN chatapp_groups g ON g.id=s.group_id WHERE s.id=?1",
                            params![key.as_str(),sent])?)).await?;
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
        let update = target.update;
        let parts: Vec<Part> = if let Some(parts) = &target.parts {
            serde_json::from_str(parts).map_err(|_| Error::Storage)?
        } else {
            let Some(text) = self
                .host
                .group_reply(&connection.bot, &thread, &target.turn)
                .await?
            else {
                return Ok(false);
            };
            let parts = if text.is_empty() {
                Vec::new()
            } else {
                format::render(&text)
            };
            let encoded = serde_json::to_string(&parts).map_err(|_| Error::Storage)?;
            let empty = parts.is_empty();
            let key = thread.clone();
            self.store.sqlite.write_async(move|db|Ok(db.execute("UPDATE chatapp_group_turns SET parts=?3,sent=?4 WHERE thread=?1 AND update_id=?2",
                params![key.as_str(),update,encoded,empty])?)).await?;
            parts
        };
        for (index, part) in parts.iter().enumerate().skip(target.next as usize) {
            let sent = self
                .group_send(
                    connection,
                    target.chat,
                    target.topic,
                    target.reply,
                    &part.text,
                    &part.entities,
                )
                .await?;
            let key = thread.clone();
            let last = index + 1 == parts.len();
            self.store.sqlite.write_async(move|db|{
                let tx=db.transaction()?;
                tx.execute("INSERT INTO chatapp_group_replies(thread,chat,message)
                    SELECT s.id,g.chat,?2 FROM chatapp_threads s JOIN chatapp_groups g ON g.id=s.group_id WHERE s.id=?1",
                    params![key.as_str(),sent])?;
                tx.execute("UPDATE chatapp_group_turns SET next_part=?3,sent=?4 WHERE thread=?1 AND update_id=?2",
                    params![key.as_str(),update,i64::try_from(index+1).map_err(|_|rusqlite::Error::InvalidQuery)?,last])?;
                tx.commit()?;
                Ok(())
            }).await?;
        }
        Ok(true)
    }
}
