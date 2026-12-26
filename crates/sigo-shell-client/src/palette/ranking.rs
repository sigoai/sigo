use super::{Candidate, PaletteTextSpan};

/// Splits `text` around the first case-insensitive occurrence of `needle`, returning `None` if
/// `needle` is empty or not found.
#[must_use]
pub fn split_highlight(text: &str, needle: &str) -> Option<PaletteTextSpan> {
    let trimmed = needle.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower_text = text.to_lowercase();
    let lower_needle = trimmed.to_lowercase();
    let byte_start = lower_text.find(&lower_needle)?;
    let byte_end = byte_start + lower_needle.len();
    // Guard against Unicode case-folding length shifts.
    if !text.is_char_boundary(byte_start) || !text.is_char_boundary(byte_end) {
        return None;
    }
    Some(PaletteTextSpan {
        pre: text[..byte_start].to_string(),
        hit: text[byte_start..byte_end].to_string(),
        post: text[byte_end..].to_string(),
    })
}

pub(super) fn plain_span(text: &str) -> PaletteTextSpan {
    PaletteTextSpan {
        pre: text.to_owned(),
        hit: String::new(),
        post: String::new(),
    }
}

fn is_word_boundary_match(text_lower: &str, idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    text_lower[..idx]
        .chars()
        .next_back()
        .is_some_and(|ch| !ch.is_alphanumeric())
}

/// Scores a candidate against a lowercased query. Returns `None` when the query does not match.
pub(super) fn score_candidate(
    cand: &Candidate,
    query: &str,
    query_lower: &str,
    recent_rank: Option<usize>,
) -> Option<(u16, Option<PaletteTextSpan>, Option<PaletteTextSpan>)> {
    let title_lower = cand.row.full_title.to_lowercase();
    let mut best_tier: Option<u16> = None;
    let mut title_span: Option<PaletteTextSpan> = None;
    let mut meta_span: Option<PaletteTextSpan> = None;

    if title_lower == query_lower {
        best_tier = Some(500);
        title_span = split_highlight(&cand.row.full_title, query);
    } else if title_lower.starts_with(query_lower) {
        best_tier = Some(420);
        title_span = split_highlight(&cand.row.full_title, query);
    } else if let Some(idx) = title_lower.find(query_lower) {
        let tier = if is_word_boundary_match(&title_lower, idx) {
            360
        } else {
            300
        };
        best_tier = Some(tier);
        title_span = split_highlight(&cand.row.full_title, query);
    }

    if let Some(pane_name) = &cand.pane_name
        && let Some(span) = split_highlight(pane_name, query)
    {
        meta_span = Some(span);
        if best_tier.is_none() {
            best_tier = Some(280);
        }
    }

    if best_tier.is_none() {
        for field in &cand.search_fields {
            if field.to_lowercase().contains(query_lower) {
                best_tier = Some(200);
                if meta_span.is_none() && cand.row.meta.to_lowercase().contains(query_lower) {
                    meta_span = split_highlight(&cand.row.meta, query);
                }
                break;
            }
        }
    }

    let tier = best_tier?;
    let kind_bonus = u16::from(20u8.saturating_sub(cand.kind_rank));
    let recent_bonus = recent_rank.map_or(0, |idx| {
        30u16.saturating_sub(u16::try_from(idx).unwrap_or(u16::MAX))
    });
    Some((tier + kind_bonus + recent_bonus, title_span, meta_span))
}
