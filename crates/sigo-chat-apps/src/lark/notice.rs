//! The cards that tell the owner of a decision.
//!
//! A Question that can be answered by typing has a button for each choice, and a press is that typed
//! answer. Every other decision has only a link to it, because it needs a Trusted device.

use serde_json::{Value, json};

use super::{
    card::{Behavior, Element, titled},
    press::ANSWER,
};
use crate::notices::{DecisionNotice, NoticeKind, Question, QuestionKind, QuestionState, REPLY};

const ONLY_IN_SIGO: &str = "You can answer this only in Sigo.";
/// How much of a typed answer the card repeats.
const ANSWER_CHARACTERS: usize = 500;

/// A decision that only a Trusted device settles.
pub(super) fn decision(notice: &DecisionNotice, link: Option<&str>) -> Value {
    let bot = &notice.bot_name;
    let title = match notice.kind {
        NoticeKind::Question => format!("{bot} has a question"),
        NoticeKind::Proposal => format!("{bot} proposed a new Bot"),
        NoticeKind::Guardrail => format!("{bot} needs your approval"),
        NoticeKind::Review => format!("{bot} needs your review"),
        NoticeKind::Error => format!("{bot} needs you"),
    };
    in_sigo(&title, &notice.summary, link)
}

/// A Question as it stands now. Once it is over, nothing is left to press.
pub(super) fn question(question: &Question, link: Option<&str>) -> Value {
    let title = match question.kind {
        QuestionKind::Typed { .. } | QuestionKind::TrustedDevice => {
            format!("{} has a question", question.bot)
        }
        QuestionKind::ProposedTask => format!("{} needs your approval", question.bot),
    };
    let over = |words: &str| {
        let elements = vec![Element::markdown(&question.line), Element::note(words)];
        titled(&title, words, elements)
    };
    match (&question.state, &question.kind) {
        (QuestionState::Answered(answer), _) => over(&format!("You answered: {}", short(answer))),
        (QuestionState::Closed, _) => over("This question is no longer open."),
        (QuestionState::Open, QuestionKind::Typed { choices }) => {
            let mut elements = vec![Element::markdown(&question.line)];
            elements.extend(choices.iter().enumerate().map(|(choice, label)| {
                let value = json!({"action": ANSWER, "choice": choice});
                Element::button(label, "medium", Behavior::Callback { value })
            }));
            elements.push(Element::note(if choices.is_empty() {
                REPLY
            } else {
                "Or reply to this message with your answer."
            }));
            titled(&title, &question.line, elements)
        }
        (QuestionState::Open, QuestionKind::TrustedDevice | QuestionKind::ProposedTask) => {
            in_sigo(&title, &question.line, link)
        }
    }
}

fn in_sigo(title: &str, line: &str, link: Option<&str>) -> Value {
    let mut elements = vec![Element::markdown(line)];
    elements.extend(link.map(Element::open_in_sigo));
    elements.push(Element::note(ONLY_IN_SIGO));
    titled(title, title, elements)
}

/// What Lark puts in the place of the card that somebody pressed.
pub(super) fn replacement(asked: &Question) -> Value {
    json!({"card": {"type": "raw", "data": question(asked, None)}})
}

fn short(answer: &str) -> String {
    let line = answer.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(ANSWER_CHARACTERS) {
        Some((end, _)) => format!("{}...", line.get(..end).unwrap_or_default()),
        None => line,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lark::card::Message;

    fn asked(kind: QuestionKind, state: QuestionState) -> Question {
        Question {
            bot: "Iris".to_owned(),
            line: "How far <at id=all></at> back?".to_owned(),
            version: 1,
            kind,
            state,
        }
    }

    fn typed(choices: &[&str]) -> QuestionKind {
        QuestionKind::Typed {
            choices: choices.iter().map(|&choice| choice.to_owned()).collect(),
        }
    }

    #[test]
    fn a_question_has_its_choices_and_loses_them_once_it_is_over() {
        let choices = ["Only Friday", &"long ".repeat(40)];
        let card = question(&asked(typed(&choices), QuestionState::Open), None);
        assert_eq!(card["header"]["title"]["content"], "Iris has a question");
        let elements = card["body"]["elements"].as_array().unwrap();
        assert_eq!(
            elements[0]["content"],
            "How far &#60;at id=all&#62;&#60;/at&#62; back?"
        );
        assert_eq!(elements[1]["text"]["content"], "Only Friday");
        assert_eq!(
            elements[1]["behaviors"],
            json!([{"type": "callback", "value": {"action": "answer", "choice": 0}}])
        );
        // Lark takes 100 characters on a button.
        let label = elements[2]["text"]["content"].as_str().unwrap();
        assert!(label.chars().count() <= 100, "{label}");
        assert_eq!(
            elements[3]["content"],
            "Or reply to this message with your answer."
        );

        let answered = QuestionState::Answered("<at id=all>\n**All** of it".to_owned());
        for (state, words) in [
            (
                answered,
                "You answered: &#60;at id=all&#62; &#42;&#42;All&#42;&#42; of it",
            ),
            (QuestionState::Closed, "This question is no longer open."),
        ] {
            let over = question(&asked(typed(&choices), state), None).to_string();
            assert!(over.contains(words), "{over}");
            assert!(!over.contains("button"));
        }
    }

    #[test]
    fn what_needs_a_trusted_device_never_has_a_button_that_reports() {
        for kind in [QuestionKind::TrustedDevice, QuestionKind::ProposedTask] {
            for link in [None, Some("https://bots.example.org/x")] {
                let card = question(&asked(kind.clone(), QuestionState::Open), link).to_string();
                assert!(!card.contains("callback"));
                assert_eq!(card.contains("open_url"), link.is_some());
                assert!(card.contains(ONLY_IN_SIGO));
            }
        }
    }

    #[test]
    fn a_card_that_lark_refuses_still_says_all_as_text() {
        let words = |card: Value| Message::Card(card).words().unwrap().wire().1;
        let open = question(&asked(typed(&["Only Friday"]), QuestionState::Open), None);
        assert!(
            words(open)
                .contains("\\n\\n- Only Friday\\n\\nOr reply to this message with your answer.")
        );
        let kind = QuestionKind::TrustedDevice;
        let link = Some("https://bots.example.org/x");
        let decision = question(&asked(kind, QuestionState::Open), link);
        assert!(words(decision).contains("Open in Sigo: https://bots.example.org/x"));
    }
}
