//! Which questions of a terminal's blocked request have been answered (first answer wins).

use crate::handler::InboxHandlerRecord;

/// The request of one terminal that an answer was for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnsweredRequest {
    pub turn: u64,
    pub blocked_at: u64,
    /// Which question was answered, as the client names it; empty when it did not.
    pub question: String,
}

/// Every answer to the blocked request a terminal waits on now. An agent can ask again without working in between, so
/// one request can hold several questions, and a late answer to any earlier one must still find it answered.
#[derive(Debug)]
pub(super) struct AnsweredQuestions {
    turn: u64,
    blocked_at: u64,
    answers: Vec<(String, InboxHandlerRecord)>,
}

impl AnsweredQuestions {
    pub(super) fn new(request: AnsweredRequest, handler: InboxHandlerRecord) -> Self {
        Self {
            turn: request.turn,
            blocked_at: request.blocked_at,
            answers: vec![(request.question, handler)],
        }
    }

    /// Adds an answer; one for another request replaces everything known about the last one.
    pub(super) fn record(&mut self, request: AnsweredRequest, handler: InboxHandlerRecord) {
        if (self.turn, self.blocked_at) == (request.turn, request.blocked_at) {
            self.answers.push((request.question, handler));
        } else {
            *self = Self::new(request, handler);
        }
    }

    /// Who answered `question` last. Named questions are told apart; an unnamed one may be any of them.
    pub(super) fn handler(
        &self,
        turn: u64,
        blocked_at: u64,
        question: &str,
    ) -> Option<&InboxHandlerRecord> {
        if (self.turn, self.blocked_at) != (turn, blocked_at) {
            return None;
        }
        self.answers
            .iter()
            .rev()
            .find(|(answered, _)| {
                answered.is_empty() || question.is_empty() || answered == question
            })
            .map(|(_, handler)| handler)
    }

    pub(super) fn last_answer_at(&self) -> u64 {
        self.answers.last().map_or(0, |(_, handler)| handler.at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handler::HandlerHolder;

    fn request(turn: u64, question: &str) -> AnsweredRequest {
        AnsweredRequest {
            turn,
            blocked_at: 2,
            question: question.to_owned(),
        }
    }

    fn by(name: &str) -> InboxHandlerRecord {
        InboxHandlerRecord {
            holder: HandlerHolder::Device {
                name: Some(name.to_owned()),
            },
            at: 1,
            input: None,
        }
    }

    fn holder(answered: &AnsweredQuestions, turn: u64, question: &str) -> Option<HandlerHolder> {
        answered
            .handler(turn, 2, question)
            .map(|record| record.holder.clone())
    }

    #[test]
    fn an_answer_covers_the_question_it_named() {
        let answered = AnsweredQuestions::new(request(1, "a"), by("phone"));
        assert_eq!(holder(&answered, 1, "a"), Some(by("phone").holder));
        assert_eq!(holder(&answered, 1, "b"), None);
        assert_eq!(holder(&answered, 2, "a"), None);
        // A client that does not name the question cannot answer the same request twice.
        assert_eq!(holder(&answered, 1, ""), Some(by("phone").holder));
        let unnamed = AnsweredQuestions::new(request(1, ""), by("phone"));
        assert_eq!(holder(&unnamed, 1, "b"), Some(by("phone").holder));
    }

    #[test]
    fn an_earlier_question_stays_answered_after_the_next_one() {
        let mut answered = AnsweredQuestions::new(request(1, "a"), by("phone"));
        answered.record(request(1, "b"), by("laptop"));
        assert_eq!(holder(&answered, 1, "a"), Some(by("phone").holder));
        assert_eq!(holder(&answered, 1, "b"), Some(by("laptop").holder));
        assert_eq!(holder(&answered, 1, "c"), None);
    }

    #[test]
    fn the_next_request_starts_without_answers() {
        let mut answered = AnsweredQuestions::new(request(1, "a"), by("phone"));
        answered.record(request(2, "b"), by("laptop"));
        assert_eq!(holder(&answered, 2, "a"), None);
        assert_eq!(holder(&answered, 1, "a"), None);
    }
}
