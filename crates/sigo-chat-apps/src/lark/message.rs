//! Sends messages and reactions. Every send has a key, and Lark shows one key once within an hour.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sigo_types::BoxFuture;

use super::{
    Session,
    api::{self, Call, Failure},
    card::Message,
};
use crate::{
    Error, Result,
    ids::MessageId,
    platform::{Outbound, Part, SendKey},
};

pub(super) const MESSAGES: &str = "/open-apis/im/v1/messages";
const REFUSED: &str = "Lark did not take this message. Read it in Sigo.";
/// The same in a group, where only the owner can read it.
const REFUSED_IN_GROUP: &str = "Lark did not take this message. My owner can read it in Sigo.";
const SEEN: &str = "OnIt";

/// How much of a message is left once Lark refused more.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Form {
    Whole,
    Words,
    /// Only that there is something to read in Sigo.
    Pointer,
}

impl Form {
    fn key(self) -> &'static str {
        match self {
            Self::Whole => "whole",
            Self::Words => "words",
            Self::Pointer => "pointer",
        }
    }
}

/// Whether there are no threads in this group, or under this message. Every other refusal of a reply
/// in a thread leaves the thread as the only place for it.
fn has_no_threads(failure: &Failure) -> bool {
    matches!(failure, Failure::Refused(230_071 | 230_072))
}

/// Whether the message that a reply goes to is no longer there.
pub(super) fn is_gone(failure: &Failure) -> bool {
    matches!(failure, Failure::Refused(230_011 | 230_110 | 231_003))
}

/// Whether Lark will not take any message where this one was sent, so that another form is no use.
fn is_out_of_reach(code: i64) -> bool {
    matches!(
        code,
        11_205
            | 230_002
            | 230_006
            | 230_011
            | 230_013
            | 230_018
            | 230_019
            | 230_029
            | 230_034
            | 230_035
            | 230_038
            | 230_050
            | 230_053
            | 230_071
            | 230_072
            | 230_075
            | 230_110
            | 230_111
            | 231_003
            | 232_009
    )
}

impl Session {
    /// One send is one message, however often it is repeated within an hour.
    fn uuid(&self, key: &SendKey, form: Form) -> String {
        let name = format!("{}/{}/{}", self.app, form.key(), key.as_ref());
        let digest = Sha256::digest(name.as_bytes());
        // 43 characters, and Lark takes 50.
        URL_SAFE_NO_PAD.encode(digest)
    }

    /// When Lark refuses a card, its words go as text, and when it refuses the words, a line says
    /// where to read them. An answer that stays in a thread never leaves it for the chat.
    pub(crate) fn send<'a>(&'a self, message: Outbound<'a>) -> BoxFuture<'a, Result<MessageId>> {
        Box::pin(async move {
            let mut content: Message = message.part.decode()?;
            let mut form = Form::Whole;
            loop {
                let failure = match self.post(&message, &content, form).await {
                    Ok(id) => return Ok(id),
                    Err(failure) => failure,
                };
                let words = match failure {
                    Failure::Refused(code) if is_out_of_reach(code) => return Err(Error::Refused),
                    Failure::Refused(_) => content.words(),
                    Failure::WordsRefused => None,
                    failure => return Err(failure.into()),
                };
                (content, form) = match words {
                    Some(words) => (words, Form::Words),
                    None if form != Form::Pointer => {
                        let line = match message.thread {
                            Some(_) => REFUSED_IN_GROUP,
                            None => REFUSED,
                        };
                        (Message::Text(line.to_owned()), Form::Pointer)
                    }
                    None => return Err(Error::Refused),
                };
            }
        })
    }

    /// Sends the card of a turn. Unlike an answer it is not worth another form, and a card that
    /// Lark does not take now it never will: [`Error::Refused`].
    pub(crate) async fn show(&self, message: Outbound<'_>) -> Result<MessageId> {
        let content: Message = message.part.decode()?;
        self.post(&message, &content, Form::Whole)
            .await
            .map_err(|failure| match failure {
                Failure::Refused(_) | Failure::WordsRefused => Error::Refused,
                failure => failure.into(),
            })
    }

    /// Puts another card in the place of one. [`Error::Refused`] when that will never work again,
    /// because the message is gone or too old, and [`Error::NotTaken`] when it can be the new card.
    pub(crate) async fn change(&self, message: &MessageId, part: &Part) -> Result<()> {
        // Also the answer while somebody presses a button of the card.
        const CARD_REFUSED: i64 = 230_099;
        let path = format!("{MESSAGES}/{}", message.as_ref());
        let (_, content) = part.decode::<Message>()?.wire();
        let body = json!({"content": content});
        match self.call(Call::new(Method::PATCH, &path).body(&body)).await {
            Ok(_) => Ok(()),
            Err(Failure::Refused(CARD_REFUSED) | Failure::WordsRefused) => Err(Error::NotTaken),
            Err(Failure::Refused(_)) => Err(Error::Refused),
            Err(failure) => Err(failure.into()),
        }
    }

    /// A reply goes in the thread under what it answers. When that is gone, it goes under the top of
    /// the thread, and where there are no threads it is a plain reply.
    async fn post(
        &self,
        message: &Outbound<'_>,
        content: &Message,
        form: Form,
    ) -> std::result::Result<MessageId, Failure> {
        let top = message.thread.map(AsRef::as_ref);
        let Some(answered) = message.reply.map(AsRef::as_ref).or(top) else {
            return self.post_to(message, content, form, None).await;
        };
        let sent = self.post_to(message, content, form, Some((answered, true)));
        match sent.await {
            Err(failure) if has_no_threads(&failure) => {
                self.post_to(message, content, form, Some((answered, false)))
                    .await
            }
            Err(failure) if is_gone(&failure) && top.is_some_and(|top| top != answered) => {
                let under = top.map(|top| (top, true));
                self.post_to(message, content, form, under).await
            }
            sent => sent,
        }
    }

    /// Sends to the chat, or as a reply to a message, in a thread or not. A key is free again once
    /// Lark refused its message.
    async fn post_to(
        &self,
        message: &Outbound<'_>,
        content: &Message,
        form: Form,
        reply: Option<(&str, bool)>,
    ) -> std::result::Result<MessageId, Failure> {
        #[derive(Deserialize)]
        struct Sent {
            message_id: MessageId,
        }
        let (kind, content) = content.wire();
        let uuid = self.uuid(message.key, form);
        let answer = if let Some((reply, in_thread)) = reply {
            let path = format!("{MESSAGES}/{reply}/reply");
            let body = json!({"msg_type": kind, "content": content, "uuid": uuid,
                "reply_in_thread": in_thread});
            self.call(Call::new(Method::POST, &path).body(&body))
                .await?
        } else {
            let body = json!({"msg_type": kind, "content": content, "uuid": uuid,
                "receive_id": message.chat});
            let call = Call::new(Method::POST, MESSAGES)
                .query(&[("receive_id_type", "chat_id")])
                .body(&body);
            self.call(call).await?
        };
        let sent: Sent = api::data(&answer)?;
        Ok(sent.message_id)
    }

    /// Shows on a message that the Bot has it. Without the reaction nothing is lost.
    pub(super) async fn react(&self, message: &MessageId) {
        let path = format!("{MESSAGES}/{}/reactions", message.as_ref());
        let body = json!({"reaction_type": {"emoji_type": SEEN}});
        let _ = self.call(Call::new(Method::POST, &path).body(&body)).await;
    }
}

#[cfg(all(test, feature = "test-support"))]
mod tests {
    use super::*;
    use crate::{
        account::Region,
        ids::{AppAccountId, ChatId, EventId},
        lark,
        test_support::{APP_ID, APP_SECRET, FakeLark},
    };
    use sigo_types::secret::SecretString;

    #[tokio::test]
    async fn what_is_refused_in_a_thread_is_not_said_outside_of_it() {
        let fake = FakeLark::start().await;
        let secret = SecretString::new(APP_SECRET.to_owned());
        let app = AppAccountId::new(APP_ID);
        let session = Session::new(fake.client(), Region::Lark, &app, secret);
        let (chat, root) = (ChatId::new("oc_1"), MessageId::new("om_root"));
        let part = &lark::render("Hello")[0];
        let send = async |event: &str| {
            let key = &SendKey::line(&EventId::new(event));
            let message = Outbound {
                chat: &chat,
                thread: None,
                reply: Some(&root),
                part,
                key,
            };
            session.send(message).await
        };
        let path = "/open-apis/im/v1/messages/om_root/reply";
        let gone = json!({"code": 230_019, "msg": "The topic does NOT exist."});
        fake.fail_next(path, 400, gone).await;
        assert!(matches!(send("one").await, Err(Error::Refused)));
        let card = json!({"code": 230_099, "msg": "Failed to create card content"});
        fake.fail_next(path, 400, card).await;
        send("two").await.unwrap();
        let sent = fake.sent().await;
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].thread.as_deref(), Some("om_root"));
        assert_eq!(sent[0].words(), "Hello");
    }
}
