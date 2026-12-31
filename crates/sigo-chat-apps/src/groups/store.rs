use super::Refusal;
use crate::{
    Error, GroupAccess, Result,
    ids::{ChatId, EventId, MessageId, PersonId, ThreadId},
    inbox::{
        GroupMessage, Work,
        store::{finish, receive, replace},
    },
    store::Store,
};
use rusqlite::{Connection, OptionalExtension, params};
use sigo_types::BoxFuture;
use sigo_types::id::{ConversationId, DecisionCardId, TurnId};

#[derive(PartialEq, Copy, Clone)]
pub(super) enum State {
    Allowed,
    Pending,
    Blocked,
}

impl State {
    fn key(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::Pending => "pending",
            Self::Blocked => "blocked",
        }
    }
}

pub(super) struct Group {
    pub id: String,
    pub chat: ChatId,
    pub name: String,
    pub state: State,
    pub access: GroupAccess,
    pub question: Option<DecisionCardId>,
    pub warned: bool,
    pub paused_at: Option<i64>,
    pub limited_at: Option<i64>,
    pub model_blocked: bool,
    /// Within the last hour, as `files`.
    pub turns: u32,
    pub files: u32,
}

/// A thread in which somebody has spoken to the Bot.
pub(super) struct JoinedThread {
    pub group: String,
    /// Whether the person asked about has done so too.
    pub takes_part: bool,
}

fn thread_ids(db: &Connection, group: &str) -> rusqlite::Result<Vec<ConversationId>> {
    db.prepare("SELECT id FROM chatapp_threads WHERE group_id=?1")?
        .query_map([group], |row| sigo_store::row_id(row, 0))?
        .collect()
}

fn block(db: &Connection, group: &str) -> rusqlite::Result<()> {
    db.execute("DELETE FROM chatapp_threads WHERE group_id=?1", [group])?;
    db.execute(
        "DELETE FROM chatapp_thread_people WHERE group_id=?1",
        [group],
    )?;
    db.execute(
        "UPDATE chatapp_groups SET state='blocked', access='answer_only', question=NULL, model_blocked=0
         WHERE id=?1",
        [group],
    )?;
    Ok(())
}

fn forget_inflight(db: &Connection, account: &str, event: &EventId) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM chatapp_group_inflight WHERE account_id=?1 AND event=?2",
        params![account, event],
    )?;
    Ok(())
}

impl Store {
    pub(super) fn group<'a>(
        &'a self,
        account: &'a str,
        chat: &'a ChatId,
        now: i64,
    ) -> BoxFuture<'a, Result<Option<Group>>> {
        Box::pin(async move {
            let (account, chat) = (account.to_owned(), chat.clone());
            let id: Option<String> = self
                .sqlite
                .read_async(move |db| {
                    Ok(db
                        .query_row(
                            "SELECT id FROM chatapp_groups WHERE account_id=?1 AND chat=?2",
                            params![account, chat],
                            |row| row.get(0),
                        )
                        .optional()?)
                })
                .await?;
            match id {
                Some(id) => self.group_by_id(&id, now).await,
                None => Ok(None),
            }
        })
    }

    pub(super) async fn group_by_id(&self, id: &str, now: i64) -> Result<Option<Group>> {
        let id = id.to_owned();
        Ok(self.sqlite.read_async(move|db|Ok(db.query_row(
            "SELECT id,name,state,access,question,warned,paused_at,limited_at,model_blocked,
                (SELECT COUNT(DISTINCT t.turn) FROM chatapp_group_turns t JOIN chatapp_threads s ON t.thread=s.id
                 WHERE s.group_id=g.id AND t.created > ?2),chat,
                (SELECT COALESCE(SUM(files),0) FROM chatapp_group_files WHERE group_id=g.id AND created > ?2)
             FROM chatapp_groups g WHERE id=?1",
            params![id,now.saturating_sub(super::HOUR)], |row| Ok(Group{
                id:row.get(0)?,name:row.get(1)?,
                state:match row.get::<_,String>(2)?.as_str() {"allowed"=>State::Allowed,"pending"=>State::Pending,_=>State::Blocked},
                access:if row.get::<_,String>(3)?=="read" {GroupAccess::Read}else{GroupAccess::AnswerOnly},
                question:row.get::<_,Option<String>>(4)?.map(|s|s.parse().map_err(|_|rusqlite::Error::InvalidQuery)).transpose()?,
                warned:row.get(5)?,paused_at:row.get(6)?,limited_at:row.get(7)?,model_blocked:row.get(8)?,turns:row.get(9)?,chat:row.get(10)?,files:row.get(11)?,
            })
        ).optional()?)).await?)
    }

    /// A group that is blocked begins anew. One that waits for the owner is allowed once they add the
    /// Bot to it, and keeps its question so that it can be taken back.
    pub(super) async fn join(
        &self,
        account: &str,
        chat: &ChatId,
        name: String,
        state: State,
        now: i64,
    ) -> Result<Group> {
        let id = chat.clone();
        let key = uuid::Uuid::new_v4().to_string();
        let account_id = account.to_owned();
        self.sqlite.write_async(move |db|{
            db.execute("INSERT INTO chatapp_groups (id,account_id,chat,name,state) VALUES(?1,?2,?3,?4,?5)
                ON CONFLICT(account_id,chat) DO UPDATE SET name=excluded.name,state=excluded.state,warned=0,
                    id=CASE state WHEN 'blocked' THEN excluded.id ELSE id END
                WHERE state='blocked' OR (state='pending' AND excluded.state='allowed')",
                params![key,account_id,id,name,state.key()])?;
            Ok(())
        }).await?;
        self.group(account, chat, now).await?.ok_or(Error::Missing)
    }

    pub(super) async fn rename(&self, group: &str, name: &str) -> Result<()> {
        let (group, name) = (group.to_owned(), name.to_owned());
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_groups SET name=?2 WHERE id=?1",
                    params![group, name],
                )?)
            })
            .await?;
        Ok(())
    }

    /// `false` when nobody has to be asked any more.
    pub(super) async fn question(&self, group: &str, card: DecisionCardId) -> Result<bool> {
        let group = group.to_owned();
        Ok(self
            .sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_groups SET question=?2 WHERE id=?1 AND state='pending'",
                    params![group, card.as_str()],
                )? == 1)
            })
            .await?)
    }

    pub(super) async fn forget_question(&self, group: &str) -> Result<()> {
        let group = group.to_owned();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_groups SET question=NULL WHERE id=?1",
                    [group],
                )?)
            })
            .await?;
        Ok(())
    }

    pub(super) async fn admit(&self, group: &str, state: State) -> Result<()> {
        let group = group.to_owned();
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "UPDATE chatapp_groups SET state=?2,question=NULL WHERE id=?1 AND state='pending'",
                    params![group, state.key()],
                )?)
            })
            .await?;
        Ok(())
    }

    /// Remembers that the group is told, together with the line that is still to be sent.
    pub(super) async fn refuse(
        &self,
        account: &str,
        event: &EventId,
        group: &str,
        because: Refusal,
        line: Work,
        now: i64,
    ) -> Result<()> {
        let (account, event, group) = (account.to_owned(), event.clone(), group.to_owned());
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                replace(&tx, &account, &event, &line)?;
                forget_inflight(&tx, &account, &event)?;
                match because {
                    Refusal::Paused => tx.execute(
                        "UPDATE chatapp_groups SET paused_at=?2 WHERE id=?1",
                        params![group, now],
                    )?,
                    Refusal::HourlyLimit => tx.execute(
                        "UPDATE chatapp_groups SET limited_at=?2 WHERE id=?1",
                        params![group, now],
                    )?,
                    Refusal::Model => tx.execute(
                        "UPDATE chatapp_groups SET model_blocked=1 WHERE id=?1",
                        [group],
                    )?,
                    Refusal::OwnerRequired => {
                        tx.execute("UPDATE chatapp_groups SET warned=1 WHERE id=?1", [group])?
                    }
                    Refusal::TooLong => 0,
                };
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(())
    }

    pub(super) async fn threads(&self, group: &str) -> Result<Vec<ConversationId>> {
        let group = group.to_owned();
        Ok(self
            .sqlite
            .read_async(move |db| Ok(thread_ids(db, &group)?))
            .await?)
    }

    pub(super) async fn revoke(&self, group: &str) -> Result<()> {
        let group = group.to_owned();
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                block(&tx, &group)?;
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(())
    }

    /// Ends the group's access with the receipt of the event, so that a crash cannot leave a group
    /// allowed that the Bot is no longer in. What was open there is left to the work.
    pub(crate) async fn leave(&self, account: &str, event: &EventId, chat: &ChatId) -> Result<()> {
        let (account, event, chat) = (account.to_owned(), event.clone(), chat.clone());
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                let group: Option<(String, Option<DecisionCardId>)> = tx
                    .query_row(
                        "SELECT id,question FROM chatapp_groups WHERE account_id=?1 AND chat=?2",
                        params![account, chat],
                        |row| Ok((row.get(0)?, sigo_store::row_optional_id(row, 1)?)),
                    )
                    .optional()?;
                let work = match group {
                    Some((group, question)) => Some(Work::Left {
                        threads: thread_ids(&tx, &group)?,
                        group,
                        question,
                    }),
                    None => None,
                };
                if receive(&tx, &account, &event, work.as_ref())?
                    && let Some(Work::Left { group, .. }) = &work
                {
                    block(&tx, group)?;
                }
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(())
    }

    pub(crate) async fn readdress_group(
        &self,
        account: &str,
        old: &ChatId,
        new: &ChatId,
    ) -> Result<()> {
        let (account, old, new) = (account.to_owned(), old.clone(), new.clone());
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                // A membership event may have created an empty destination before the change of its id.
                tx.execute(
                    "DELETE FROM chatapp_groups WHERE account_id=?1 AND chat=?3
                    AND EXISTS(SELECT 1 FROM chatapp_groups WHERE account_id=?1 AND chat=?2)
                    AND NOT EXISTS(SELECT 1 FROM chatapp_threads WHERE group_id=chatapp_groups.id)",
                    params![account, old, new],
                )?;
                tx.execute(
                    "UPDATE chatapp_groups SET chat=?3 WHERE account_id=?1 AND chat=?2",
                    params![account, old, new],
                )?;
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(())
    }

    pub(super) async fn thread(
        &self,
        group: &str,
        message: &GroupMessage,
    ) -> Result<Option<ConversationId>> {
        let group = group.to_owned();
        let (thread, reply, chat) = (
            message.thread.clone(),
            message.reply.clone(),
            message.chat.clone(),
        );
        Ok(self.sqlite.read_async(move|db|Ok(db.query_row(
            "SELECT t.id FROM chatapp_threads t WHERE t.group_id=?1 AND (t.chat_thread=?2 OR (t.chat_thread IS NULL AND ?2 IS NULL AND
                EXISTS(SELECT 1 FROM chatapp_group_replies r WHERE r.thread=t.id AND r.chat=?3 AND r.message=?4)))",
            params![group,thread,chat,reply],|r|sigo_store::row_id(r,0)).optional()?)).await?)
    }

    /// Remembers that the person spoke to the Bot in this thread, while the group is allowed.
    pub(super) async fn take_part(
        &self,
        group: &str,
        thread: &ThreadId,
        person: &PersonId,
    ) -> Result<()> {
        let (group, thread, person) = (group.to_owned(), thread.clone(), person.clone());
        self.sqlite
            .write_async(move |db| {
                Ok(db.execute(
                    "INSERT INTO chatapp_thread_people(group_id,chat_thread,person)
                     SELECT id,?2,?3 FROM chatapp_groups WHERE id=?1 AND state='allowed'
                     ON CONFLICT DO NOTHING",
                    params![group, thread, person],
                )?)
            })
            .await?;
        Ok(())
    }

    /// `None` when nobody has spoken to the Bot in this thread, or the group is not allowed.
    pub(super) async fn joined_thread(
        &self,
        account: &str,
        chat: &ChatId,
        thread: &ThreadId,
        person: &PersonId,
    ) -> Result<Option<JoinedThread>> {
        let account = account.to_owned();
        let (chat, thread, person) = (chat.clone(), thread.clone(), person.clone());
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db
                    .query_row(
                        "SELECT g.id, MAX(p.person=?4) FROM chatapp_groups g
                         JOIN chatapp_thread_people p ON p.group_id=g.id
                         WHERE g.account_id=?1 AND g.chat=?2 AND g.state='allowed' AND p.chat_thread=?3
                         GROUP BY g.id",
                        params![account, chat, thread, person],
                        |row| {
                            Ok(JoinedThread {
                                group: row.get(0)?,
                                takes_part: row.get(1)?,
                            })
                        },
                    )
                    .optional()?)
            })
            .await?)
    }

    /// Remembers how many files a message had the computer ask for.
    pub(super) async fn count_files(
        &self,
        group: &str,
        event: &EventId,
        files: usize,
        now: i64,
    ) -> Result<()> {
        let (group, event) = (group.to_owned(), event.clone());
        let files = u32::try_from(files).unwrap_or(u32::MAX);
        self.sqlite
            .write_async(move |db| {
                db.execute(
                    "DELETE FROM chatapp_group_files WHERE created <= ?1",
                    [now.saturating_sub(super::HOUR)],
                )?;
                // The owner may have removed the group meanwhile.
                Ok(db.execute(
                    "INSERT INTO chatapp_group_files(group_id,event,files,created)
                     SELECT id,?2,?3,?4 FROM chatapp_groups WHERE id=?1
                     ON CONFLICT(group_id,event) DO UPDATE SET files=files+excluded.files",
                    params![group, event, files, now],
                )?)
            })
            .await?;
        Ok(())
    }

    pub(super) async fn accept_group(
        &self,
        account: &str,
        event: &EventId,
        turn: &TurnId,
        asker: &PersonId,
        pending: Inflight,
    ) -> Result<()> {
        let (account, event, turn) = (account.to_owned(), event.clone(), turn.clone());
        let asker = asker.clone();
        let Inflight {
            thread,
            chat,
            message,
            created: now,
        } = pending;
        self.sqlite.write_async(move|db|{
            let tx=db.transaction()?;
            finish(&tx,&account,&event,Some(&turn))?;
            forget_inflight(&tx,&account,&event)?;
            tx.execute("INSERT INTO chatapp_group_turns(thread,event,turn,original_chat,message,created)
                SELECT ?1,?2,?3,?4,?5,?6 WHERE NOT EXISTS (SELECT 1 FROM chatapp_group_turns WHERE thread=?1 AND turn=?3)",
                params![thread.as_str(),event,turn.as_str(),chat,message,now])?;
            tx.execute("INSERT INTO chatapp_turn_askers(thread,turn,person) VALUES(?1,?2,?3) ON CONFLICT DO NOTHING",
                params![thread.as_str(),turn.as_str(),asker])?;
            tx.execute("UPDATE chatapp_groups SET model_blocked=0 WHERE id=(SELECT group_id FROM chatapp_threads WHERE id=?1)",[thread.as_str()])?;
            tx.commit()?;
            Ok(())
        }).await?;
        Ok(())
    }
}

impl Store {
    pub(super) async fn chats(&self, account: &str) -> Result<Vec<ChatId>> {
        let account = account.to_owned();
        Ok(self.sqlite.read_async(move|db|{
            let mut query=db.prepare("SELECT chat FROM chatapp_groups WHERE account_id=?1 AND state!='blocked' ORDER BY name,id")?;
            Ok(query.query_map([account],|r|r.get(0))?.collect::<rusqlite::Result<_>>()?)
        }).await?)
    }

    pub(super) async fn group_bot(
        &self,
        account: String,
        id: String,
    ) -> Result<sigo_types::id::BotId> {
        self.sqlite.read_async(move|db|Ok(db.query_row("SELECT a.bot_id FROM chatapp_accounts a JOIN chatapp_groups g ON a.id=g.account_id
            WHERE a.id=?1 AND g.id=?2 AND g.state!='blocked'",params![account,id],|r|sigo_store::row_id(r,0)).optional()?)).await?.ok_or(Error::Missing)
    }

    pub(super) async fn set_access(
        &self,
        id: &str,
        bot: sigo_types::id::BotId,
        access: GroupAccess,
        host: std::sync::Arc<dyn crate::Host>,
    ) -> Result<()> {
        let level = match access {
            GroupAccess::AnswerOnly => "answer_only",
            GroupAccess::Read => "read",
        };
        let id = id.to_owned();
        let threads = self.threads(&id).await?;
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                if tx.execute(
                    "UPDATE chatapp_groups SET access=?2 WHERE id=?1 AND state='allowed'",
                    params![id, level],
                )? != 1
                {
                    return Err(rusqlite::Error::InvalidQuery.into());
                }
                for thread in threads {
                    host.set_access(&tx, &bot, &thread, access)
                        .map_err(|_| rusqlite::Error::InvalidQuery)?;
                }
                tx.commit()?;
                Ok(())
            })
            .await?;
        Ok(())
    }
}

pub(super) struct Inflight {
    pub thread: ConversationId,
    pub chat: ChatId,
    pub message: MessageId,
    pub created: i64,
}

fn reserve(
    db: &Connection,
    account: &str,
    event: &EventId,
    pending: &Inflight,
) -> rusqlite::Result<()> {
    let Inflight {
        thread,
        chat,
        message,
        created,
    } = pending;
    db.execute(
        "INSERT INTO chatapp_group_inflight(account_id,event,thread,chat,message,created)
         VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT (account_id,event) DO UPDATE SET thread=excluded.thread,
         chat=excluded.chat,message=excluded.message,created=excluded.created",
        params![account, event, thread.as_str(), chat, message, created],
    )?;
    Ok(())
}

impl Store {
    pub(super) async fn pending_question(&self, group: &str) -> Result<Option<DecisionCardId>> {
        let group = group.to_owned();
        Ok(self
            .sqlite
            .read_async(move |db| {
                Ok(db.query_row(
                    "SELECT question FROM chatapp_groups WHERE id=?1",
                    [group],
                    |row| sigo_store::row_optional_id(row, 0),
                )?)
            })
            .await?)
    }

    /// Names the conversation of a message until its turn is there.
    pub(super) async fn reserve(
        &self,
        account: &str,
        thread: ConversationId,
        event: &EventId,
        message: &GroupMessage,
        now: i64,
    ) -> Result<Inflight> {
        let (account, event) = (account.to_owned(), event.clone());
        let pending = Inflight {
            thread,
            chat: message.chat.clone(),
            message: message.message.clone(),
            created: now,
        };
        Ok(self
            .sqlite
            .write_async(move |db| {
                reserve(db, &account, &event, &pending)?;
                Ok(pending)
            })
            .await?)
    }

    /// Opens the conversation of a message, binds it to the group and reserves it, all in one
    /// transaction. A message that is taken again, after a crash or an error, finds the
    /// conversation that it has, or none was opened. `None` when the group is no longer allowed.
    pub(super) async fn open_thread(
        &self,
        connection: &crate::Connection,
        group: &Group,
        event: &EventId,
        message: &GroupMessage,
        now: i64,
        host: std::sync::Arc<dyn crate::Host>,
    ) -> Result<Option<Inflight>> {
        let (account, bot, app) = (
            connection.id.clone(),
            connection.bot.clone(),
            connection.app,
        );
        let (group, name, access) = (group.id.clone(), group.name.clone(), group.access);
        let (event, chat_thread) = (event.clone(), message.thread.clone());
        let (chat, message) = (message.chat.clone(), message.message.clone());
        self.sqlite
            .write_async(move |db| {
                let tx = db.transaction()?;
                let thread = match host.open_thread(&tx, &bot, app, &name, access) {
                    Ok(thread) => thread,
                    Err(error) => return Ok(Err(error)),
                };
                let bound = tx.execute(
                    "INSERT INTO chatapp_threads(id,group_id,chat_thread)
                     SELECT ?1,id,?3 FROM chatapp_groups WHERE id=?2 AND state='allowed'",
                    params![thread.as_str(), group, chat_thread],
                )?;
                if bound != 1 {
                    return Ok(Ok(None));
                }
                let pending = Inflight {
                    thread,
                    chat,
                    message,
                    created: now,
                };
                reserve(&tx, &account, &event, &pending)?;
                tx.commit()?;
                Ok(Ok(Some(pending)))
            })
            .await?
    }

    pub(super) async fn inflight(
        &self,
        account: &str,
        event: &EventId,
    ) -> Result<Option<Inflight>> {
        let (account, event) = (account.to_owned(), event.clone());
        Ok(self.sqlite.read_async(move |db| Ok(db.query_row("SELECT thread,chat,message,created FROM chatapp_group_inflight WHERE account_id=?1 AND event=?2",
            params![account,event],|row| Ok(Inflight{thread:sigo_store::row_id(row,0)?,chat:row.get(1)?,message:row.get(2)?,created:row.get(3)?})).optional()?)).await?)
    }

    pub(super) async fn abandon(&self, account: &str, event: &EventId) -> Result<()> {
        let (account, event) = (account.to_owned(), event.clone());
        self.sqlite
            .write_async(move |db| Ok(forget_inflight(db, &account, &event)?))
            .await?;
        Ok(())
    }
}
