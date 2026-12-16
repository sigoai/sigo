use std::collections::BTreeSet;
use std::ops::Range;

use cssparser::{ParseError, Parser, Token, UnicodeRange};
use url::Url;

use crate::{
    Capture, CaptureError, Kind, ResourceSource, check_size, resource_error, resource_url,
};

const MAX_CSS_DEPTH: usize = 64;
const MAX_IMPORT_DEPTH: usize = 8;

enum Replacement {
    Remove,
    Asset(String, Kind),
    Import(String, String),
}

type Edit = (Range<usize>, Replacement);

pub(crate) async fn stylesheet(
    capture: &mut Capture<'_, impl ResourceSource>,
    url: Url,
    characters: &BTreeSet<u32>,
    chain: &mut Vec<Url>,
) -> Result<String, CaptureError> {
    if chain.len() >= MAX_IMPORT_DEPTH || chain.contains(&url) {
        return Err(resource_error(
            url.as_str(),
            "stylesheet imports are cyclic or too deep",
        ));
    }
    let resource = capture.resource(&url).await?;
    if resource.mime != "text/css" {
        return Err(resource_error(url.as_str(), "expected a CSS stylesheet"));
    }
    let css = std::str::from_utf8(&resource.bytes)
        .map_err(|_| resource_error(url.as_str(), "expected a UTF-8 stylesheet"))?
        .to_owned();
    let base = resource.url.clone();
    chain.push(url);
    let result = rewrite(capture, &css, Some(&base), characters, chain).await;
    chain.pop();
    result
}

pub(crate) async fn rewrite(
    capture: &mut Capture<'_, impl ResourceSource>,
    css: &str,
    base: Option<&Url>,
    characters: &BTreeSet<u32>,
    chain: &mut Vec<Url>,
) -> Result<String, CaptureError> {
    let mut parser = Parser::new(css);
    let mut edits = Vec::new();
    scan(&mut parser, characters, Kind::Image, false, 0, &mut edits)
        .map_err(|err| resource_error(base.map_or("inline CSS", Url::as_str), err))?;
    let mut result = String::new();
    let mut previous = 0;
    for (range, edit) in edits {
        result.push_str(&css[previous..range.start]);
        match edit {
            Replacement::Remove => {}
            Replacement::Asset(value, kind) => {
                let uri = capture.embed(&value, kind, base).await?;
                result.push_str("url(\"");
                push_escaped_string(&mut result, &uri);
                result.push_str("\")");
            }
            Replacement::Import(value, conditions) => {
                let url = resource_url(&value, base)?;
                let sheet = Box::pin(stylesheet(capture, url, characters, chain)).await?;
                if conditions.is_empty() {
                    result.push_str(&sheet);
                } else {
                    result.push_str("@media ");
                    result.push_str(&conditions);
                    result.push('{');
                    result.push_str(&sheet);
                    result.push('}');
                }
            }
        }
        previous = range.end;
        check_size(result.len())?;
    }
    result.push_str(&css[previous..]);
    check_size(result.len())?;
    Ok(result)
}

fn push_escaped_string(out: &mut String, value: &str) {
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\22 "),
            '\\' => out.push_str("\\5c "),
            '<' => out.push_str("\\3c "),
            _ => out.push(ch),
        }
    }
}

fn scan(
    parser: &mut Parser<'_>,
    characters: &BTreeSet<u32>,
    asset_kind: Kind,
    image_set: bool,
    depth: usize,
    edits: &mut Vec<Edit>,
) -> Result<(), &'static str> {
    if depth >= MAX_CSS_DEPTH {
        return Err("stylesheet rules are nested too deeply");
    }
    while !parser.is_exhausted() {
        parser.skip_whitespace();
        let start = parser.position().byte_index();
        let Ok(token) = parser.next().cloned() else {
            break;
        };
        match token {
            Token::AtKeyword(name) if name.eq_ignore_ascii_case("import") => {
                parse_import(parser, start, edits)?;
            }
            Token::AtKeyword(name) if name.eq_ignore_ascii_case("font-face") => {
                parser
                    .expect_curly_bracket_block()
                    .map_err(|_| "invalid @font-face")?;
                let backup = edits.len();
                let keep = parser
                    .parse_nested_block(|nested| {
                        let original = nested.state();
                        let needed = font_needed(nested, characters);
                        nested.reset(&original);
                        if needed {
                            scan(nested, characters, Kind::Font, false, depth + 1, edits)
                                .map_err(|message| ParseError::custom(message))?;
                        } else {
                            while nested.next().is_ok() {}
                        }
                        Ok(needed)
                    })
                    .map_err(css_error)?;
                if !keep {
                    edits.truncate(backup);
                    edits.push((start..parser.position().byte_index(), Replacement::Remove));
                }
            }
            Token::UnquotedUrl(value) => {
                add_url(parser, start, &value, asset_kind, edits);
            }
            Token::Function(name) if is_url_function(&name) => {
                let value = parser
                    .parse_nested_block(|nested| nested.expect_string_cloned().map_err(Into::into))
                    .map_err(css_error)?;
                add_url(parser, start, &value, asset_kind, edits);
            }
            Token::BadUrl(_) => return Err("invalid CSS resource URL"),
            Token::QuotedString(value) if image_set => {
                add_url(parser, start, &value, asset_kind, edits);
            }
            token @ (Token::Function(_)
            | Token::ParenthesisBlock
            | Token::SquareBracketBlock
            | Token::CurlyBracketBlock) => {
                let image_set = matches!(token, Token::Function(name)
                    if ["image-set", "-webkit-image-set", "image"].iter().any(|function| name.eq_ignore_ascii_case(function)));
                parser
                    .parse_nested_block(|nested| {
                        scan(nested, characters, asset_kind, image_set, depth + 1, edits)
                            .map_err(|message| ParseError::custom(message))
                    })
                    .map_err(css_error)?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn css_error(error: ParseError<&'static str>) -> &'static str {
    match error.kind {
        cssparser::ParseErrorKind::Custom(reason) => reason,
        cssparser::ParseErrorKind::Basic(_) => "invalid CSS resource syntax",
    }
}

fn is_url_function(name: &str) -> bool {
    name.eq_ignore_ascii_case("url") || name.eq_ignore_ascii_case("src")
}

fn add_url(parser: &Parser<'_>, start: usize, value: &str, kind: Kind, edits: &mut Vec<Edit>) {
    if crate::is_external(value) {
        edits.push((
            start..parser.position().byte_index(),
            Replacement::Asset(value.to_owned(), kind),
        ));
    }
}

fn parse_import(
    parser: &mut Parser<'_>,
    start: usize,
    edits: &mut Vec<Edit>,
) -> Result<(), &'static str> {
    let url = parser
        .expect_url_or_string()
        .map_err(|_| "invalid CSS import URL")?;
    let before_conditions = parser.position();
    let mut end_conditions = before_conditions;
    while let Ok(token) = parser.next() {
        if matches!(token, Token::Semicolon) {
            break;
        }
        end_conditions = parser.position();
    }
    let conditions = parser.slice(before_conditions..end_conditions).trim();
    if !crate::is_external(&url) {
        return Ok(());
    }
    if conditions.starts_with("layer") || conditions.starts_with("supports(") {
        return Err("unsupported stylesheet import");
    }
    edits.push((
        start..parser.position().byte_index(),
        Replacement::Import(url.to_string(), conditions.to_owned()),
    ));
    Ok(())
}

fn font_needed(parser: &mut Parser<'_>, characters: &BTreeSet<u32>) -> bool {
    let mut at_start = true;
    while let Ok(token) = parser.next().cloned() {
        if at_start
            && matches!(token, Token::Ident(ref name) if name.eq_ignore_ascii_case("unicode-range"))
            && parser.expect_colon().is_ok()
        {
            loop {
                let Ok(range) = UnicodeRange::parse(parser) else {
                    return true;
                };
                if characters.range(range.start..=range.end).next().is_some() {
                    return true;
                }
                if parser.expect_comma().is_err() {
                    return false;
                }
            }
        }
        at_start = matches!(token, Token::Semicolon);
    }
    true
}
