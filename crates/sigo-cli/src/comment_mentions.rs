//! `@Name` in the text of `sigo task comment` (decision 0215): the text keeps what a person or an agent
//! typed, and each name of a member becomes the link that every Sigo app shows as a mention.

use std::collections::BTreeSet;
use std::path::Path;

use sigo_service_client::WorkspaceMember;
use sigo_types::id::WorkspaceId;

use crate::codes::ErrorCode;
use crate::output::CliError;
use crate::workspace::{read_workspace_members, sanitize_display};

/// One or more members who are called what stands after an `@`.
struct Named<'a> {
    /// Bytes of the text that the name takes.
    len: usize,
    members: Vec<&'a WorkspaceMember>,
}

/// Turns each `@Name` of a member into a mention. Reads the members only when the text has a name.
pub(crate) async fn link_mentions(
    state_dir: &Path,
    workspace_id: &WorkspaceId,
    body: String,
) -> Result<String, CliError> {
    let signs = mention_signs(&body);
    if signs.is_empty() {
        return Ok(body);
    }
    let members = read_workspace_members(state_dir, workspace_id)
        .await
        .map_err(|error| CliError {
            message: format!(
                "Could not read the members, so nobody can be mentioned. {}",
                error.message
            ),
            next: "Try again, or write \\@ to keep an @ as text.".to_owned(),
            ..error
        })?;
    link_members(&body, &signs, &members)
}

fn link_members(
    body: &str,
    signs: &[usize],
    members: &[WorkspaceMember],
) -> Result<String, CliError> {
    let mut text = String::with_capacity(body.len());
    let mut copied = 0;
    for &sign in signs {
        if sign < copied {
            continue;
        }
        let Some(after) = body.get(sign + 1..) else {
            continue;
        };
        let Some(named) = find_named(after, members) else {
            continue;
        };
        let written = after.get(..named.len).unwrap_or(after);
        let [member] = named.members.as_slice() else {
            return Err(ambiguous(written, &named.members));
        };
        text.push_str(body.get(copied..sign).unwrap_or_default());
        text.push_str(&mention(member));
        copied = sign + 1 + named.len;
    }
    text.push_str(body.get(copied..).unwrap_or_default());
    Ok(text)
}

fn ambiguous(written: &str, members: &[&WorkspaceMember]) -> CliError {
    let candidates: Vec<String> = members
        .iter()
        .map(|member| {
            // A Guest does not see the addresses of the others.
            let address = member.email.as_deref();
            format!(
                "{} (@{})",
                sanitize_display(&member.name),
                sanitize_display(address.unwrap_or(member.account_id.as_str()))
            )
        })
        .collect();
    CliError::new(
        ErrorCode::Usage,
        format!(
            "@{} is the name of {} members: {}.",
            sanitize_display(written),
            members.len(),
            candidates.join(", ")
        ),
        "Write the full name, or what stands in brackets, to say who is meant.",
    )
}

fn mention(member: &WorkspaceMember) -> String {
    let mut label = String::new();
    for ch in member.name.trim().chars() {
        if matches!(ch, '\\' | '[' | ']') {
            label.push('\\');
        }
        label.push(ch);
    }
    format!("[@{label}](sigo://member/{})", member.account_id)
}

/// Who is meant: an email address, a full name, a first name, or an Account ID, in this order. The longest one counts, so
/// that `@Mei Chen` is not the member called Mei.
fn find_named<'a>(after: &str, members: &'a [WorkspaceMember]) -> Option<Named<'a>> {
    let by = |called: fn(&WorkspaceMember) -> &str| {
        let fits: Vec<(usize, &WorkspaceMember)> = members
            .iter()
            .filter_map(|member| Some((prefix_len(after, called(member))?, member)))
            .collect();
        let len = fits.iter().map(|(len, _)| *len).max()?;
        let members = fits
            .into_iter()
            .filter(|(fit, _)| *fit == len)
            .map(|(_, member)| member)
            .collect();
        Some(Named { len, members })
    };
    by(|member| member.email.as_deref().unwrap_or_default())
        .or_else(|| by(|member| member.name.trim()))
        .or_else(|| by(|member| member.name.split_whitespace().next().unwrap_or_default()))
        .or_else(|| by(|member| member.account_id.as_str()))
}

/// How many bytes of `text` say `name`, whatever the case, when the word ends there.
fn prefix_len(text: &str, name: &str) -> Option<usize> {
    if name.is_empty() {
        return None;
    }
    let mut rest = text.chars();
    let mut last = None;
    for expected in name.chars() {
        let found = rest.next()?;
        if !found.to_lowercase().eq(expected.to_lowercase()) {
            return None;
        }
        last = Some(found);
    }
    let goes_on = rest
        .clone()
        .next()
        .is_some_and(|next| is_word(next) && last.is_some_and(is_word));
    (!goes_on).then(|| text.len() - rest.as_str().len())
}

/// Letters that make one word with the next. Chinese and Japanese have no space after a name.
fn is_word(ch: char) -> bool {
    ch == '_' || (ch.is_alphanumeric() && u32::from(ch) < 0x0250)
}

/// Where an `@` may start a mention: not in code, in an address, in a link, or after a backslash.
fn mention_signs(body: &str) -> Vec<usize> {
    let code = code_starts(body);
    let mut signs = Vec::new();
    let mut before = None;
    for (at, ch) in body.char_indices() {
        let starts =
            before.is_none_or(|b: char| !is_word(b) && !matches!(b, '.' | '/' | '[' | '\\'));
        if ch == '@' && starts && !code.contains(&at) {
            signs.push(at);
        }
        before = Some(ch);
    }
    signs
}

/// The bytes of `body` with an `@` in a code block or a code span.
fn code_starts(body: &str) -> BTreeSet<usize> {
    let mut inside = BTreeSet::new();
    let mut fence: Option<(char, usize)> = None;
    let mut prose = Vec::new();
    let mut offset = 0;
    for line in body.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let mark = trimmed.chars().next().filter(|ch| matches!(ch, '`' | '~'));
        let run = mark.map_or(0, |mark| {
            trimmed.chars().take_while(|ch| *ch == mark).count()
        });
        let opens = run >= 3 && !trimmed.get(run..).unwrap_or_default().contains('`');
        match fence {
            Some((open, length)) => {
                add_signs(&mut inside, offset, line);
                if mark == Some(open) && run >= length && trimmed.trim_end().len() == run {
                    fence = None;
                }
            }
            None if opens => {
                add_signs(&mut inside, offset, line);
                fence = mark.map(|mark| (mark, run));
            }
            None => prose.push((offset, line)),
        }
        offset += line.len();
    }
    for (offset, line) in prose {
        let mut at = 0;
        while let Some(start) = line.get(at..).and_then(|rest| rest.find('`')) {
            let start = at + start;
            let run = backticks(line, start);
            let mut end = start + run;
            let close = loop {
                let Some(next) = line.get(end..).and_then(|rest| rest.find('`')) else {
                    break None;
                };
                let next = end + next;
                let length = backticks(line, next);
                end = next + length;
                if length == run {
                    break Some(end);
                }
            };
            if let Some(end) = close {
                add_signs(
                    &mut inside,
                    offset + start,
                    line.get(start..end).unwrap_or_default(),
                );
                at = end;
            } else {
                at = start + run;
            }
        }
    }
    inside
}

fn backticks(line: &str, at: usize) -> usize {
    line.get(at..).map_or(0, |rest| {
        rest.bytes().take_while(|byte| *byte == b'`').count()
    })
}

fn add_signs(inside: &mut BTreeSet<usize>, offset: usize, code: &str) {
    inside.extend(code.match_indices('@').map(|(at, _)| offset + at));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(id: &str, name: &str, email: &str) -> WorkspaceMember {
        serde_json::from_value(serde_json::json!({
            "accountId": id, "name": name, "email": email, "role": "member",
        }))
        .expect("parse a member")
    }

    fn members() -> Vec<WorkspaceMember> {
        vec![
            member("mei", "Mei", "mei@example.test"),
            member("chen", "Mei Chen", "chen@example.test"),
            member("sam1", "Sam Hill", "hill@example.test"),
            member("sam2", "Sam Lake", "lake@example.test"),
            member("noor", "Noor [ops]", "noor@example.test"),
            // A Chinese name, which no space follows.
            member("li", "\u{674e}\u{96f7}", "li@example.test"),
        ]
    }

    fn linked(body: &str) -> Result<String, CliError> {
        link_members(body, &mention_signs(body), &members())
    }

    #[test]
    fn names_become_mentions() {
        for (body, expected) in [
            ("@Mei look", "[@Mei](sigo://member/mei) look"),
            (
                "(@mei chen, @Mei)",
                "([@Mei Chen](sigo://member/chen), [@Mei](sigo://member/mei))",
            ),
            (
                "ask @lake@example.test.",
                "ask [@Sam Lake](sigo://member/sam2).",
            ),
            ("@sam2", "[@Sam Lake](sigo://member/sam2)"),
            ("@noor", "[@Noor \\[ops\\]](sigo://member/noor)"),
            (
                "\u{8bf7}@\u{674e}\u{96f7}\u{770b}",
                "\u{8bf7}[@\u{674e}\u{96f7}](sigo://member/li)\u{770b}",
            ),
        ] {
            assert_eq!(linked(body).expect("link"), expected);
        }
    }

    #[test]
    fn other_signs_stay_text() {
        for body in [
            "@Meike and @types/node",
            "write to mei@example.test",
            "`@Mei` and ``a ` @Mei``",
            "```\n@Mei\n```",
            "~~~sh\n@Mei\n```\n@Mei\n~~~",
            "\\@Mei",
            "[@Mei](sigo://member/mei)",
        ] {
            assert_eq!(linked(body).expect("link"), body);
        }
    }

    #[test]
    fn a_name_after_code_is_a_mention() {
        assert_eq!(
            linked("```\n@Mei\n```\nan open ` and @Mei").expect("link"),
            "```\n@Mei\n```\nan open ` and [@Mei](sigo://member/mei)"
        );
    }

    #[test]
    fn a_shared_name_is_refused_with_its_candidates() {
        let error = linked("@Sam please").expect_err("refuse");
        assert_eq!(error.code, ErrorCode::Usage);
        assert_eq!(
            error.message,
            "@Sam is the name of 2 members: Sam Hill (@hill@example.test), Sam Lake (@lake@example.test)."
        );
    }
}
