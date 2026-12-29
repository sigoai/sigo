//! What Lark refuses for as long as the test says so.

use super::FakeLark;

impl FakeLark {
    /// From now on this chat takes no message, for the reason that the code has, or takes all again.
    pub async fn close_chat(&self, chat: &str, code: Option<i64>) {
        let mut state = self.api.state.lock().await;
        state.closed.retain(|(closed, _)| closed != chat);
        state
            .closed
            .extend(code.map(|code| (chat.to_owned(), code)));
    }

    /// From now on no card may be changed to one with these words.
    pub async fn dislike(&self, words: &str) {
        self.api.state.lock().await.disliked.push(words.to_owned());
    }
}
