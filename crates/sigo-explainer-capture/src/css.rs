use std::collections::BTreeSet;
use std::ops::Range;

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
    let mut lexer = Lexer::new(css);
    let mut edits = Vec::new();
    scan(
        &mut lexer,
        characters,
        Kind::Image,
        false,
        0,
        None,
        &mut edits,
    )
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum BlockEnd {
    Paren,
    Bracket,
    Brace,
}

impl BlockEnd {
    fn matches(self, kind: &TokenKind) -> bool {
        matches!(
            (self, kind),
            (Self::Paren, TokenKind::CloseParen)
                | (Self::Bracket, TokenKind::CloseBracket)
                | (Self::Brace, TokenKind::CloseBrace)
        )
    }
}

fn scan(
    lexer: &mut Lexer<'_>,
    characters: &BTreeSet<u32>,
    asset_kind: Kind,
    image_set: bool,
    depth: usize,
    stop: Option<BlockEnd>,
    edits: &mut Vec<Edit>,
) -> Result<(), &'static str> {
    if depth >= MAX_CSS_DEPTH {
        return Err("stylesheet rules are nested too deeply");
    }
    while let Some(token) = lexer.next_token() {
        if let Some(end) = stop
            && end.matches(&token.kind)
        {
            return Ok(());
        }
        let start = token.span.start;
        match token.kind {
            TokenKind::AtKeyword(name) if name.eq_ignore_ascii_case("import") => {
                parse_import(lexer, start, depth, stop, edits)?;
            }
            TokenKind::AtKeyword(name) if name.eq_ignore_ascii_case("font-face") => {
                if !matches!(
                    lexer.next_token(),
                    Some(Token {
                        kind: TokenKind::OpenBrace,
                        ..
                    })
                ) {
                    return Err("invalid @font-face");
                }
                let block_start = lexer.pos();
                let keep = font_needed(lexer, characters, depth + 1)?;
                let block_end = lexer.pos();
                if keep {
                    lexer.set_pos(block_start);
                    scan(
                        lexer,
                        characters,
                        Kind::Font,
                        false,
                        depth + 1,
                        Some(BlockEnd::Brace),
                        edits,
                    )?;
                } else {
                    edits.push((start..block_end, Replacement::Remove));
                }
            }
            TokenKind::UnquotedUrl(value) => {
                add_url(start..token.span.end, &value, asset_kind, edits);
            }
            TokenKind::Function(name) if is_url_function(&name) => {
                let (value, end) = parse_url_function_args(lexer, "invalid CSS resource syntax")?;
                add_url(start..end, &value, asset_kind, edits);
            }
            TokenKind::BadUrl => return Err("invalid CSS resource URL"),
            TokenKind::String(value) if image_set => {
                add_url(start..token.span.end, &value, asset_kind, edits);
            }
            TokenKind::BadString if image_set => return Err("invalid CSS resource syntax"),
            TokenKind::Function(name) => {
                let next_image_set = is_image_set_function(&name);
                scan(
                    lexer,
                    characters,
                    asset_kind,
                    next_image_set,
                    depth + 1,
                    Some(BlockEnd::Paren),
                    edits,
                )?;
            }
            TokenKind::OpenParen => {
                scan(
                    lexer,
                    characters,
                    asset_kind,
                    false,
                    depth + 1,
                    Some(BlockEnd::Paren),
                    edits,
                )?;
            }
            TokenKind::OpenBracket => {
                scan(
                    lexer,
                    characters,
                    asset_kind,
                    false,
                    depth + 1,
                    Some(BlockEnd::Bracket),
                    edits,
                )?;
            }
            TokenKind::OpenBrace => {
                scan(
                    lexer,
                    characters,
                    asset_kind,
                    false,
                    depth + 1,
                    Some(BlockEnd::Brace),
                    edits,
                )?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn is_url_function(name: &str) -> bool {
    name.eq_ignore_ascii_case("url") || name.eq_ignore_ascii_case("src")
}

fn is_image_set_function(name: &str) -> bool {
    name.eq_ignore_ascii_case("image-set")
        || name.eq_ignore_ascii_case("-webkit-image-set")
        || name.eq_ignore_ascii_case("image")
}

fn parse_url_function_args(
    lexer: &mut Lexer<'_>,
    error: &'static str,
) -> Result<(String, usize), &'static str> {
    let Some(Token {
        kind: TokenKind::String(value),
        ..
    }) = lexer.next_token()
    else {
        return Err(error);
    };
    let Some(Token {
        kind: TokenKind::CloseParen,
        span,
    }) = lexer.next_token()
    else {
        return Err(error);
    };
    Ok((value, span.end))
}

fn add_url(span: Range<usize>, value: &str, kind: Kind, edits: &mut Vec<Edit>) {
    if crate::is_external(value) {
        edits.push((span, Replacement::Asset(value.to_owned(), kind)));
    }
}

fn parse_import(
    lexer: &mut Lexer<'_>,
    start: usize,
    depth: usize,
    stop: Option<BlockEnd>,
    edits: &mut Vec<Edit>,
) -> Result<(), &'static str> {
    let url = match lexer.next_token().map(|token| token.kind) {
        Some(TokenKind::String(value) | TokenKind::UnquotedUrl(value)) => value,
        Some(TokenKind::Function(name)) if name.eq_ignore_ascii_case("url") => {
            parse_url_function_args(lexer, "invalid CSS import URL")?.0
        }
        _ => return Err("invalid CSS import URL"),
    };
    let before_conditions = lexer.pos();
    let mut end_conditions = before_conditions;
    let mut end_import = before_conditions;
    let mut first_condition = None;
    while let Some(token) = lexer.next_token() {
        if let Some(end) = stop
            && end.matches(&token.kind)
        {
            lexer.set_pos(token.span.start);
            end_import = token.span.start;
            break;
        }
        if matches!(token.kind, TokenKind::Semicolon) {
            end_import = token.span.end;
            break;
        }
        if first_condition.is_none() {
            first_condition = Some(token.kind.clone());
        }
        match token.kind {
            TokenKind::Function(_) | TokenKind::OpenParen => {
                skip_balanced_block(lexer, BlockEnd::Paren, depth + 1)?;
            }
            TokenKind::OpenBracket => {
                skip_balanced_block(lexer, BlockEnd::Bracket, depth + 1)?;
            }
            TokenKind::OpenBrace => {
                return Err("invalid CSS import syntax");
            }
            _ => {}
        }
        end_conditions = lexer.pos();
        end_import = end_conditions;
    }
    if !crate::is_external(&url) {
        return Ok(());
    }
    if is_unsupported_import_condition(first_condition.as_ref()) {
        return Err("unsupported stylesheet import");
    }
    let conditions = if first_condition.is_some() {
        lexer
            .slice(before_conditions..end_conditions)
            .trim()
            .to_owned()
    } else {
        String::new()
    };
    edits.push((start..end_import, Replacement::Import(url, conditions)));
    Ok(())
}

fn is_unsupported_import_condition(first: Option<&TokenKind>) -> bool {
    match first {
        Some(TokenKind::Ident(name)) => name.eq_ignore_ascii_case("layer"),
        Some(TokenKind::Function(name)) => {
            name.eq_ignore_ascii_case("layer") || name.eq_ignore_ascii_case("supports")
        }
        _ => false,
    }
}

fn skip_balanced_block(
    lexer: &mut Lexer<'_>,
    end: BlockEnd,
    depth: usize,
) -> Result<(), &'static str> {
    if depth >= MAX_CSS_DEPTH {
        return Err("stylesheet rules are nested too deeply");
    }
    while let Some(token) = lexer.next_token() {
        if end.matches(&token.kind) {
            return Ok(());
        }
        match token.kind {
            TokenKind::Function(_) | TokenKind::OpenParen => {
                skip_balanced_block(lexer, BlockEnd::Paren, depth + 1)?;
            }
            TokenKind::OpenBracket => {
                skip_balanced_block(lexer, BlockEnd::Bracket, depth + 1)?;
            }
            TokenKind::OpenBrace => {
                skip_balanced_block(lexer, BlockEnd::Brace, depth + 1)?;
            }
            _ => {}
        }
    }
    Ok(())
}

enum UnicodeRangeOutcome {
    Valid { any_match: bool, ended_block: bool },
    Invalid,
}

fn font_needed(
    lexer: &mut Lexer<'_>,
    characters: &BTreeSet<u32>,
    depth: usize,
) -> Result<bool, &'static str> {
    if depth >= MAX_CSS_DEPTH {
        return Err("stylesheet rules are nested too deeply");
    }
    let mut at_start = true;
    let mut matched: Option<bool> = None;
    let mut invalid_range = false;
    while let Some(token) = lexer.next_token() {
        match token.kind {
            TokenKind::CloseBrace => break,
            TokenKind::Semicolon => {
                at_start = true;
            }
            TokenKind::Ident(ref name)
                if at_start && name.eq_ignore_ascii_case("unicode-range") =>
            {
                at_start = false;
                let before_colon = lexer.pos();
                if matches!(
                    lexer.next_token(),
                    Some(Token {
                        kind: TokenKind::Colon,
                        ..
                    })
                ) {
                    let after_colon = lexer.pos();
                    match parse_unicode_range_list(lexer, characters) {
                        UnicodeRangeOutcome::Valid {
                            any_match,
                            ended_block,
                        } => {
                            matched = Some(any_match);
                            if ended_block {
                                break;
                            }
                            at_start = true;
                        }
                        UnicodeRangeOutcome::Invalid => {
                            invalid_range = true;
                            lexer.set_pos(after_colon);
                        }
                    }
                } else {
                    lexer.set_pos(before_colon);
                }
            }
            TokenKind::Function(_) | TokenKind::OpenParen => {
                at_start = false;
                skip_balanced_block(lexer, BlockEnd::Paren, depth + 1)?;
            }
            TokenKind::OpenBracket => {
                at_start = false;
                skip_balanced_block(lexer, BlockEnd::Bracket, depth + 1)?;
            }
            TokenKind::OpenBrace => {
                at_start = false;
                skip_balanced_block(lexer, BlockEnd::Brace, depth + 1)?;
            }
            _ => {
                at_start = false;
            }
        }
    }
    if invalid_range {
        return Ok(true);
    }
    Ok(matched.unwrap_or(true))
}

fn parse_unicode_range_list(
    lexer: &mut Lexer<'_>,
    characters: &BTreeSet<u32>,
) -> UnicodeRangeOutcome {
    let mut any_match = false;
    loop {
        let Some((start, end)) = lexer.parse_unicode_range() else {
            return UnicodeRangeOutcome::Invalid;
        };
        if characters.range(start..=end).next().is_some() {
            any_match = true;
        }
        lexer.skip_ws_and_comments();
        match lexer.peek_byte() {
            Some(b',') => lexer.advance(1),
            Some(b';') => {
                lexer.advance(1);
                return UnicodeRangeOutcome::Valid {
                    any_match,
                    ended_block: false,
                };
            }
            Some(b'}') => {
                lexer.advance(1);
                return UnicodeRangeOutcome::Valid {
                    any_match,
                    ended_block: true,
                };
            }
            None => {
                return UnicodeRangeOutcome::Valid {
                    any_match,
                    ended_block: true,
                };
            }
            _ => return UnicodeRangeOutcome::Invalid,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TokenKind {
    Ident(String),
    Function(String),
    AtKeyword(String),
    String(String),
    BadString,
    UnquotedUrl(String),
    BadUrl,
    Colon,
    Semicolon,
    OpenParen,
    CloseParen,
    OpenBracket,
    CloseBracket,
    OpenBrace,
    CloseBrace,
    Other,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokenKind,
    span: Range<usize>,
}

struct Lexer<'a> {
    input: &'a str,
    pos: usize,
}

impl<'a> Lexer<'a> {
    fn new(input: &'a str) -> Self {
        Self { input, pos: 0 }
    }

    fn pos(&self) -> usize {
        self.pos
    }

    fn set_pos(&mut self, pos: usize) {
        self.pos = pos;
    }

    fn slice(&self, range: Range<usize>) -> &'a str {
        &self.input[range]
    }

    fn bytes(&self) -> &'a [u8] {
        self.input.as_bytes()
    }

    fn peek_byte(&self) -> Option<u8> {
        self.bytes().get(self.pos).copied()
    }

    fn peek_byte_at(&self, offset: usize) -> Option<u8> {
        self.bytes().get(self.pos + offset).copied()
    }

    fn peek_char(&self) -> Option<char> {
        self.input[self.pos..].chars().next()
    }

    fn advance(&mut self, bytes: usize) {
        self.pos += bytes;
    }

    fn next_char(&mut self) -> Option<char> {
        let ch = self.peek_char()?;
        self.pos += ch.len_utf8();
        Some(ch)
    }

    fn skip_whitespace(&mut self) {
        while let Some(byte) = self.peek_byte() {
            if is_css_whitespace(byte) {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn skip_ws_and_comments(&mut self) {
        loop {
            self.skip_whitespace();
            if self.peek_byte() == Some(b'/') && self.peek_byte_at(1) == Some(b'*') {
                self.pos += 2;
                if let Some(end) = self.input[self.pos..].find("*/") {
                    self.pos += end + 2;
                } else {
                    self.pos = self.input.len();
                    break;
                }
            } else {
                break;
            }
        }
    }

    fn is_valid_escape_at(&self, offset: usize) -> bool {
        self.peek_byte_at(offset) == Some(b'\\')
            && !matches!(
                self.peek_byte_at(offset + 1),
                None | Some(b'\n' | b'\r' | 0x0C)
            )
    }

    fn would_start_ident_at(&self, offset: usize) -> bool {
        let Some(ch) = self.input[self.pos + offset..].chars().next() else {
            return false;
        };
        match ch {
            '-' => {
                let next_offset = offset + 1;
                match self.input[self.pos + next_offset..].chars().next() {
                    Some('-') => true,
                    Some(next) if is_ident_start_char(next) => true,
                    Some('\\') => self.is_valid_escape_at(next_offset),
                    _ => false,
                }
            }
            '\\' => self.is_valid_escape_at(offset),
            ch => is_ident_start_char(ch),
        }
    }

    fn would_start_number(&self) -> bool {
        match self.peek_byte() {
            Some(b'0'..=b'9') => true,
            Some(b'.') => matches!(self.peek_byte_at(1), Some(b'0'..=b'9')),
            Some(b'+' | b'-') => match self.peek_byte_at(1) {
                Some(b'0'..=b'9') => true,
                Some(b'.') => matches!(self.peek_byte_at(2), Some(b'0'..=b'9')),
                _ => false,
            },
            _ => false,
        }
    }

    fn consume_escape(&mut self) -> char {
        let mut value: u32 = 0;
        let mut digits = 0usize;
        while digits < 6 {
            let Some(digit) = self.peek_byte().and_then(hex_value) else {
                break;
            };
            value = (value << 4) | digit;
            digits += 1;
            self.pos += 1;
        }
        if digits > 0 {
            if self.peek_byte() == Some(b'\r') && self.peek_byte_at(1) == Some(b'\n') {
                self.pos += 2;
            } else if self.peek_byte().is_some_and(is_css_whitespace) {
                self.pos += 1;
            }
            if value == 0 || value > 0x10_FFFF || (0xD800..=0xDFFF).contains(&value) {
                return '\u{FFFD}';
            }
            return char::from_u32(value).unwrap_or('\u{FFFD}');
        }
        self.next_char().unwrap_or('\u{FFFD}')
    }

    fn consume_ident(&mut self) -> String {
        let mut ident = String::new();
        while let Some(ch) = self.peek_char() {
            if is_ident_char(ch) {
                self.pos += ch.len_utf8();
                ident.push(ch);
            } else if ch == '\\' && self.is_valid_escape_at(0) {
                self.pos += 1;
                ident.push(self.consume_escape());
            } else {
                break;
            }
        }
        ident
    }

    fn consume_string(&mut self, quote: u8) -> TokenKind {
        self.pos += 1;
        let mut value = String::new();
        while let Some(ch) = self.peek_char() {
            if ch as u32 == u32::from(quote) {
                self.pos += 1;
                return TokenKind::String(value);
            }
            match ch {
                '\n' | '\r' | '\x0C' => return TokenKind::BadString,
                '\\' => {
                    self.pos += 1;
                    match self.peek_byte() {
                        None => return TokenKind::BadString,
                        Some(b'\r') => {
                            self.pos += 1;
                            if self.peek_byte() == Some(b'\n') {
                                self.pos += 1;
                            }
                        }
                        Some(b'\n' | 0x0C) => {
                            self.pos += 1;
                        }
                        Some(_) => value.push(self.consume_escape()),
                    }
                }
                _ => {
                    self.pos += ch.len_utf8();
                    value.push(ch);
                }
            }
        }
        TokenKind::BadString
    }

    fn consume_url_token(&mut self) -> TokenKind {
        self.skip_whitespace();
        let mut value = String::new();
        loop {
            let Some(ch) = self.peek_char() else {
                return TokenKind::BadUrl;
            };
            match ch {
                ')' => {
                    self.pos += 1;
                    return TokenKind::UnquotedUrl(value);
                }
                ' ' | '\t' | '\n' | '\r' | '\x0C' => {
                    self.skip_whitespace();
                    if self.peek_byte() == Some(b')') {
                        self.pos += 1;
                        return TokenKind::UnquotedUrl(value);
                    }
                    self.consume_bad_url_remnants();
                    return TokenKind::BadUrl;
                }
                '"' | '\'' | '(' => {
                    self.consume_bad_url_remnants();
                    return TokenKind::BadUrl;
                }
                ch if is_non_printable(ch) => {
                    self.consume_bad_url_remnants();
                    return TokenKind::BadUrl;
                }
                '\\' => {
                    if self.is_valid_escape_at(0) {
                        self.pos += 1;
                        value.push(self.consume_escape());
                    } else {
                        self.consume_bad_url_remnants();
                        return TokenKind::BadUrl;
                    }
                }
                _ => {
                    self.pos += ch.len_utf8();
                    value.push(ch);
                }
            }
        }
    }

    fn consume_bad_url_remnants(&mut self) {
        while let Some(ch) = self.peek_char() {
            if ch == ')' {
                self.pos += 1;
                return;
            }
            if ch == '\\' && self.is_valid_escape_at(0) {
                self.pos += 1;
                let _ = self.consume_escape();
            } else {
                self.pos += ch.len_utf8();
            }
        }
    }

    fn consume_number_or_dimension(&mut self) {
        if matches!(self.peek_byte(), Some(b'+' | b'-')) {
            self.pos += 1;
        }
        while matches!(self.peek_byte(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        if self.peek_byte() == Some(b'.') && matches!(self.peek_byte_at(1), Some(b'0'..=b'9')) {
            self.pos += 2;
            while matches!(self.peek_byte(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek_byte(), Some(b'e' | b'E')) {
            let exp_digits = match self.peek_byte_at(1) {
                Some(b'0'..=b'9') => Some(2),
                Some(b'+' | b'-') if matches!(self.peek_byte_at(2), Some(b'0'..=b'9')) => Some(3),
                _ => None,
            };
            if let Some(skip) = exp_digits {
                self.pos += skip;
                while matches!(self.peek_byte(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
        }
        if self.peek_byte() == Some(b'%') {
            self.pos += 1;
        } else if self.would_start_ident_at(0) {
            let _ = self.consume_ident();
        }
    }

    fn next_token(&mut self) -> Option<Token> {
        self.skip_ws_and_comments();
        let start = self.pos;
        let byte = self.peek_byte()?;
        let kind = match byte {
            b'"' | b'\'' => self.consume_string(byte),
            b':' => {
                self.pos += 1;
                TokenKind::Colon
            }
            b';' => {
                self.pos += 1;
                TokenKind::Semicolon
            }
            b'(' => {
                self.pos += 1;
                TokenKind::OpenParen
            }
            b')' => {
                self.pos += 1;
                TokenKind::CloseParen
            }
            b'[' => {
                self.pos += 1;
                TokenKind::OpenBracket
            }
            b']' => {
                self.pos += 1;
                TokenKind::CloseBracket
            }
            b'{' => {
                self.pos += 1;
                TokenKind::OpenBrace
            }
            b'}' => {
                self.pos += 1;
                TokenKind::CloseBrace
            }
            b'@' => {
                self.pos += 1;
                if self.would_start_ident_at(0) {
                    TokenKind::AtKeyword(self.consume_ident())
                } else {
                    TokenKind::Other
                }
            }
            b'#' => {
                self.pos += 1;
                if self.peek_char().is_some_and(|ch| {
                    is_ident_char(ch) || (ch == '\\' && self.is_valid_escape_at(0))
                }) {
                    let _ = self.consume_ident();
                }
                TokenKind::Other
            }
            _ if self.would_start_number() => {
                self.consume_number_or_dimension();
                TokenKind::Other
            }
            _ if self.would_start_ident_at(0) => {
                let ident = self.consume_ident();
                if self.peek_byte() == Some(b'(') {
                    self.pos += 1;
                    if ident.eq_ignore_ascii_case("url") {
                        let saved = self.pos;
                        self.skip_whitespace();
                        let quoted = matches!(self.peek_byte(), Some(b'"' | b'\''));
                        self.pos = saved;
                        if quoted {
                            TokenKind::Function(ident)
                        } else {
                            self.consume_url_token()
                        }
                    } else {
                        TokenKind::Function(ident)
                    }
                } else {
                    TokenKind::Ident(ident)
                }
            }
            _ => {
                let _ = self.next_char();
                TokenKind::Other
            }
        };
        Some(Token {
            kind,
            span: start..self.pos,
        })
    }

    fn parse_unicode_range(&mut self) -> Option<(u32, u32)> {
        self.skip_ws_and_comments();
        if !matches!(self.peek_byte(), Some(b'u' | b'U')) || self.peek_byte_at(1) != Some(b'+') {
            return None;
        }
        self.advance(2);

        let mut start: u32 = 0;
        let mut hex_count = 0usize;
        while hex_count < 6 {
            let Some(digit) = self.peek_byte().and_then(hex_value) else {
                break;
            };
            start = (start << 4) | digit;
            hex_count += 1;
            self.advance(1);
        }

        let mut wildcard_count = 0usize;
        while hex_count + wildcard_count < 6 && self.peek_byte() == Some(b'?') {
            wildcard_count += 1;
            self.advance(1);
        }

        if hex_count == 0 && wildcard_count == 0 {
            return None;
        }

        let (range_start, range_end) = if wildcard_count > 0 {
            if matches!(self.peek_byte(), Some(b'?' | b'-'))
                || self.peek_byte().and_then(hex_value).is_some()
            {
                return None;
            }
            let shift = 4 * u32::try_from(wildcard_count).ok()?;
            let range_start = start << shift;
            let range_end = ((start + 1) << shift) - 1;
            (range_start, range_end)
        } else if self.peek_byte() == Some(b'-') {
            self.advance(1);
            let mut end: u32 = 0;
            let mut end_count = 0usize;
            while end_count < 6 {
                let Some(digit) = self.peek_byte().and_then(hex_value) else {
                    break;
                };
                end = (end << 4) | digit;
                end_count += 1;
                self.advance(1);
            }
            if end_count == 0 || self.peek_byte().and_then(hex_value).is_some() {
                return None;
            }
            (start, end)
        } else {
            if self.peek_byte() == Some(b'?') || self.peek_byte().and_then(hex_value).is_some() {
                return None;
            }
            (start, start)
        };

        if self.peek_char().is_some_and(is_ident_char) {
            return None;
        }
        if range_start > 0x10_FFFF || range_start > range_end {
            return None;
        }
        Some((range_start, range_end.min(0x10_FFFF)))
    }
}

fn is_css_whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0C)
}

fn is_ident_start_char(ch: char) -> bool {
    ch.is_ascii_alphabetic() || ch == '_' || !ch.is_ascii()
}

fn is_ident_char(ch: char) -> bool {
    is_ident_start_char(ch) || ch.is_ascii_digit() || ch == '-'
}

fn is_non_printable(ch: char) -> bool {
    matches!(ch, '\x00'..='\x08' | '\x0B' | '\x0E'..='\x1F' | '\x7F')
}

fn hex_value(byte: u8) -> Option<u32> {
    match byte {
        b'0'..=b'9' => Some(u32::from(byte - b'0')),
        b'a'..=b'f' => Some(u32::from(byte - b'a') + 10),
        b'A'..=b'F' => Some(u32::from(byte - b'A') + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::{BTreeSet, HashMap};

    use url::Url;

    use crate::{CaptureError, Resource, ResourceSource, capture};

    use super::{Capture, MAX_CSS_DEPTH, MAX_IMPORT_DEPTH, rewrite};

    struct MapSource {
        entries: HashMap<String, (String, Vec<u8>)>,
        requests: RefCell<Vec<String>>,
    }

    impl MapSource {
        fn new(entries: &[(&str, &str, &[u8])]) -> Self {
            Self {
                entries: entries
                    .iter()
                    .map(|(path, mime, bytes)| {
                        ((*path).to_owned(), ((*mime).to_owned(), bytes.to_vec()))
                    })
                    .collect(),
                requests: RefCell::new(Vec::new()),
            }
        }

        fn insert(&mut self, path: impl Into<String>, mime: &str, bytes: impl Into<Vec<u8>>) {
            self.entries
                .insert(path.into(), (mime.to_owned(), bytes.into()));
        }
    }

    impl ResourceSource for MapSource {
        fn fetch(&self, url: Url) -> impl Future<Output = Result<Resource, CaptureError>> {
            self.requests.borrow_mut().push(url.path().to_owned());
            let (mime, bytes) = self
                .entries
                .get(url.path())
                .unwrap_or_else(|| panic!("unexpected fetch: {}", url.as_str()));
            std::future::ready(Ok(Resource {
                url,
                mime: mime.clone(),
                bytes: bytes.clone(),
            }))
        }
    }

    fn chars(text: &str) -> BTreeSet<u32> {
        text.chars().map(u32::from).collect()
    }

    async fn run_rewrite(
        css: &str,
        base: Option<&str>,
        text: &str,
        source: &MapSource,
    ) -> Result<String, CaptureError> {
        let mut capture = Capture {
            source,
            resources: HashMap::new(),
            encoded_bytes: 0,
            resource_bytes: 0,
        };
        let base = base.map(|url| Url::parse(url).unwrap());
        rewrite(
            &mut capture,
            css,
            base.as_ref(),
            &chars(text),
            &mut Vec::new(),
        )
        .await
    }

    #[tokio::test]
    async fn handles_escaped_quotes_and_hex_escapes_in_css_strings() {
        let source = MapSource::new(&[
            ("/a%22b.png", "image/png", b"png1"),
            ("/c'd.png", "image/png", b"png2"),
            ("/hex.png", "image/png", b"png3"),
        ]);
        let css = r#"
            .a { background: url("https://cdn.example/a\"b.png"); }
            .b { background: url('https://cdn.example/c\'d.png'); }
            .c { background: \75 rl("https://cdn.example/hex\2e png"); }
        "#;
        let out = run_rewrite(css, None, "", &source).await.unwrap();
        assert!(!out.contains("cdn.example"));
        assert_eq!(out.matches("data:image/png;base64,").count(), 3);
    }

    #[tokio::test]
    async fn ignores_comments_inside_font_face_import_and_url_functions() {
        let source = MapSource::new(&[
            (
                "/sub.css",
                "text/css",
                br#"body { background: url("img.png" /* trailing */); }"#,
            ),
            ("/img.png", "image/png", b"img"),
            ("/cjk.woff2", "font/woff2", b"font"),
        ]);
        let css = r#"
            @import /* before url */ url("https://cdn.example/sub.css" /* inside url */) /* before media */ screen /* after media */;
            @font-face /* before brace */ {
                /* comment */ font-family: Demo;
                src: /* leading */ src(/* inner */ "https://cdn.example/cjk.woff2" /* after */);
                /* before range */ unicode-range /* before colon */ : /* before value */ U+4E?? /* end */;
            }
        "#;
        let out = run_rewrite(css, None, "\u{4E2D}", &source).await.unwrap();
        assert!(!out.contains("cdn.example"));
        assert!(out.contains("@media /* before media */ screen{"));
        assert!(out.contains("data:image/png;base64,"));
        assert!(out.contains("data:font/woff2;base64,"));
    }

    #[tokio::test]
    async fn prunes_font_faces_using_wildcard_and_multiple_unicode_ranges() {
        let source = MapSource::new(&[
            ("/keep-wildcard.woff2", "font/woff2", b"w1"),
            ("/keep-multi.woff2", "font/woff2", b"w2"),
            ("/drop-wildcard.woff2", "font/woff2", b"w3"),
            ("/drop-multi.woff2", "font/woff2", b"w4"),
        ]);
        let css = r"
            @font-face { src: url(https://cdn.example/keep-wildcard.woff2); unicode-range: U+4E??; }
            @font-face { src: url(https://cdn.example/keep-multi.woff2); unicode-range: U+0030-0039, U+3040-309F, U+0041; }
            @font-face { src: url(https://cdn.example/drop-wildcard.woff2); unicode-range: U+5F??; }
            @font-face { src: url(https://cdn.example/drop-multi.woff2); unicode-range: U+0030-0039, U+1F600-1F64F; }
        ";
        let out = run_rewrite(css, None, "\u{4E00}A", &source).await.unwrap();
        assert!(!out.contains("drop-wildcard"));
        assert!(!out.contains("drop-multi"));
        assert_eq!(
            *source.requests.borrow(),
            ["/keep-wildcard.woff2", "/keep-multi.woff2"]
        );
    }

    #[tokio::test]
    async fn rewrites_image_set_webkit_image_set_and_image_string_urls_only() {
        let source = MapSource::new(&[
            ("/a.png", "image/png", b"a"),
            ("/b.png", "image/png", b"b"),
            ("/c.png", "image/png", b"c"),
        ]);
        let css = r#"
            .x {
                background-image: image-set("https://cdn.example/a.png" type("image/png") 1x);
                mask-image: -webkit-image-set('https://cdn.example/b.png' 2x);
                content: image("https://cdn.example/c.png", #fff);
                font-family: "https://cdn.example/not-an-image.png";
            }
        "#;
        let out = run_rewrite(css, None, "", &source).await.unwrap();
        assert_eq!(*source.requests.borrow(), ["/a.png", "/b.png", "/c.png"]);
        assert!(out.contains(r#"type("image/png")"#));
        assert!(out.contains(r#"font-family: "https://cdn.example/not-an-image.png""#));
    }

    #[tokio::test]
    async fn rejects_bad_and_unterminated_urls() {
        let source = MapSource::new(&[]);
        for bad in [
            "a { background: url(https://cdn.example/a b.png); }",
            "a { background: url(https://cdn.example/unterminated.png",
            "a { background: url(https://cdn.example/a'b.png); }",
            "a { background: url(\"https://cdn.example/a.png\" extra); }",
            "a { background: url(\"https://cdn.example/a.png\"; }",
            "a { background: url(\"https://cdn.example/a.png",
            "a { background: src(\"https://cdn.example/a.png\n\"); }",
            "a { background: url(/* comment */ \"https://cdn.example/a.png\"); }",
        ] {
            let err = run_rewrite(bad, None, "", &source).await.unwrap_err();
            assert!(
                matches!(err, CaptureError::Resource { .. }),
                "expected resource error for `{bad}`, got {err}"
            );
        }
    }

    #[tokio::test]
    async fn rejects_unsupported_import_conditions_cycles_and_depth() {
        let source = MapSource::new(&[
            ("/a.css", "text/css", br#"@import "b.css";"#),
            ("/b.css", "text/css", br#"@import "a.css";"#),
        ]);
        for unsupported in [
            r#"@import "https://cdn.example/a.css" layer;"#,
            r#"@import "https://cdn.example/a.css" layer(base);"#,
            r#"@import "https://cdn.example/a.css" /* note */ supports(display: grid);"#,
        ] {
            let err = run_rewrite(unsupported, None, "", &source)
                .await
                .unwrap_err()
                .to_string();
            assert!(err.contains("unsupported stylesheet import"), "{err}");
        }

        let cycle_err = run_rewrite(r#"@import "https://cdn.example/a.css";"#, None, "", &source)
            .await
            .unwrap_err()
            .to_string();
        assert!(cycle_err.contains("cyclic or too deep"), "{cycle_err}");

        let mut deep_source = MapSource::new(&[]);
        for idx in 0..=MAX_IMPORT_DEPTH {
            deep_source.insert(
                format!("/d{idx}.css"),
                "text/css",
                format!("@import \"d{}.css\";", idx + 1).into_bytes(),
            );
        }
        let depth_err = run_rewrite(
            r#"@import "https://cdn.example/d0.css";"#,
            None,
            "",
            &deep_source,
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(depth_err.contains("cyclic or too deep"), "{depth_err}");
    }

    #[tokio::test]
    async fn rejects_deeply_nested_css_blocks() {
        let source = MapSource::new(&[]);
        let open = "{".repeat(MAX_CSS_DEPTH);
        let close = "}".repeat(MAX_CSS_DEPTH);
        let css = format!("{open}a{{color:red}}{close}");
        let err = run_rewrite(&css, None, "", &source)
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains("nested too deeply"), "{err}");
    }

    #[tokio::test]
    async fn rejects_html_raw_text_style_terminator_in_captured_css() {
        let source = MapSource::new(&[(
            "/evil.css",
            "text/css",
            br"body { color: red; } /* </StYlE><script>alert(1)</script> */",
        )]);
        let linked = capture(
            r#"<link rel="stylesheet" href="https://cdn.example/evil.css">"#,
            &source,
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(
            linked.contains("stylesheet contains an HTML raw text terminator"),
            "{linked}"
        );

        let imported = capture(
            r#"<style>@import "https://cdn.example/evil.css";</style>"#,
            &source,
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(
            imported.contains("stylesheet contains an HTML raw text terminator"),
            "{imported}"
        );
    }

    #[tokio::test]
    async fn rejects_import_with_block_so_following_rules_cannot_bypass_capture() {
        let source = MapSource::new(&[
            ("/a.css", "text/css", b"h1 { color: black; }"),
            ("/a.png", "image/png", b"a"),
            ("/b.png", "image/png", b"b"),
        ]);
        for malformed in [
            r##"@import "#x" {} body { background: url(https://cdn.example/a.png); }"##,
            r#"@import "https://cdn.example/a.css" {} body { background: url(https://cdn.example/b.png); }"#,
            r#"@import "https://cdn.example/a.css" body { background: url(https://cdn.example/b.png); }"#,
        ] {
            let err = run_rewrite(malformed, None, "", &source)
                .await
                .unwrap_err()
                .to_string();
            assert!(
                err.contains("invalid CSS import syntax"),
                "expected invalid CSS import syntax for `{malformed}`, got: {err}"
            );
        }
        assert!(source.requests.borrow().is_empty());
    }

    #[tokio::test]
    async fn handles_unquoted_url_escapes_line_continuations_and_non_url_tokens() {
        let source = MapSource::new(&[
            ("/a)b.png", "image/png", b"p1"),
            ("/split.png", "image/png", b"p2"),
            ("/only-comment.css", "text/css", b"p{color:blue}"),
        ]);
        let css = "@import \"https://cdn.example/only-comment.css\" /* just a comment */;\n\
            #url(https://cdn.example/ignored-hash.png) { content: 10url(https://cdn.example/ignored-dim.png); }\n\
            .u { background: url(https://cdn.example/a\\)b.png); }\n\
            .s { background: url(\"https://cdn.example/sp\\\nlit.png\"); }";
        let out = run_rewrite(css, None, "", &source).await.unwrap();
        assert!(out.contains("p{color:blue}"));
        assert!(!out.contains("@media"));
        assert!(out.contains("ignored-hash.png"));
        assert!(out.contains("ignored-dim.png"));
        assert_eq!(
            *source.requests.borrow(),
            ["/only-comment.css", "/a)b.png", "/split.png"]
        );
    }
}
