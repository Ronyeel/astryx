//! Lightweight lexical syntax highlighter for JavaScript and TypeScript.
//!
//! Runs in Rust over only the requested line window while tracking multiline
//! comment/template state from line 1, keeping syntax highlighting off the
//! webview main thread on low-spec hardware.

use serde::Serialize;

#[repr(u8)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TokenKind {
    Plain = 0,
    Keyword = 1,
    String = 2,
    Comment = 3,
    Number = 4,
    Type = 5,
    Function = 6,
    Constant = 7,
    Operator = 8,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightedLine {
    pub line_number: usize,
    pub is_import_or_export: bool,
    pub tokens: Vec<(u8, String)>,
}

pub struct HighlightWindow {
    pub total_lines: usize,
    pub start_line: usize,
    pub has_more: bool,
    pub lines: Vec<HighlightedLine>,
}

pub fn highlight_window(content: &str, start_line: usize, line_limit: usize) -> HighlightWindow {
    if content.is_empty() {
        return HighlightWindow {
            total_lines: 0,
            start_line: 1,
            has_more: false,
            lines: Vec::new(),
        };
    }

    let start_line = start_line.max(1);
    let line_limit = line_limit.clamp(1, 2_000);
    let end_line = start_line.saturating_add(line_limit).saturating_sub(1);

    let mut total_lines = 0usize;
    let mut lines = Vec::new();
    let mut in_block_comment = false;
    let mut in_template_string = false;

    for raw_line in content.split('\n') {
        total_lines += 1;
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if total_lines <= end_line {
            let capture = total_lines >= start_line;
            let tokens = tokenize_line(
                line,
                &mut in_block_comment,
                &mut in_template_string,
                capture,
            );
            if capture {
                lines.push(HighlightedLine {
                    line_number: total_lines,
                    is_import_or_export: starts_with_import_or_export(line),
                    tokens,
                });
            }
        }
    }

    // Match `str::lines()` semantics when content ends with a trailing newline.
    if content.ends_with('\n') && total_lines > 1 {
        total_lines -= 1;
        if lines
            .last()
            .is_some_and(|last| last.line_number > total_lines)
        {
            lines.pop();
        }
    }

    let last_returned = lines.last().map(|line| line.line_number).unwrap_or(0);
    HighlightWindow {
        total_lines,
        start_line,
        has_more: !lines.is_empty() && last_returned < total_lines,
        lines,
    }
}

fn starts_with_import_or_export(line: &str) -> bool {
    let trimmed = line.trim_start();
    for kw in ["import", "export"] {
        if let Some(rest) = trimmed.strip_prefix(kw) {
            if rest.bytes().next().map_or(true, |b| !is_ident_continue(b)) {
                return true;
            }
        }
    }
    false
}

fn tokenize_line(
    line: &str,
    in_block_comment: &mut bool,
    in_template_string: &mut bool,
    capture: bool,
) -> Vec<(u8, String)> {
    let mut tokens = Vec::<(u8, String)>::new();
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut index = 0usize;
    let mut previous_word = "";

    while index < len {
        if *in_block_comment {
            if let Some(rel) = line[index..].find("*/") {
                let end = index + rel + 2;
                if capture {
                    push_token(&mut tokens, TokenKind::Comment, &line[index..end]);
                }
                index = end;
                *in_block_comment = false;
            } else {
                if capture {
                    push_token(&mut tokens, TokenKind::Comment, &line[index..]);
                }
                break;
            }
            continue;
        }

        if *in_template_string {
            let mut end = index;
            let mut escaped = false;
            let mut closed = false;
            while end < len {
                let b = bytes[end];
                if !escaped && b == b'`' {
                    end += 1;
                    closed = true;
                    break;
                }
                escaped = !escaped && b == b'\\';
                end += 1;
            }
            if capture {
                push_token(&mut tokens, TokenKind::String, &line[index..end]);
            }
            index = end;
            if closed {
                *in_template_string = false;
            } else {
                break;
            }
            continue;
        }

        let b = bytes[index];
        if b == b'/' && bytes.get(index + 1) == Some(&b'/') {
            if capture {
                push_token(&mut tokens, TokenKind::Comment, &line[index..]);
            }
            break;
        }
        if b == b'/' && bytes.get(index + 1) == Some(&b'*') {
            *in_block_comment = true;
            continue;
        }

        if b == b'"' || b == b'\'' || b == b'`' {
            let quote = b;
            let mut end = index + 1;
            let mut escaped = false;
            let mut closed = false;
            while end < len {
                let ch = bytes[end];
                if !escaped && ch == quote {
                    end += 1;
                    closed = true;
                    break;
                }
                escaped = !escaped && ch == b'\\';
                end += 1;
            }
            if capture {
                push_token(&mut tokens, TokenKind::String, &line[index..end]);
            }
            if quote == b'`' && !closed {
                *in_template_string = true;
            }
            index = end;
            continue;
        }

        if !capture {
            // Outside the visible window we only need to track multiline comments/templates.
            let step = if bytes[index].is_ascii() {
                1
            } else {
                line[index..].chars().next().map_or(1, char::len_utf8)
            };
            index += step;
            continue;
        }

        if b.is_ascii_digit() {
            let end = scan_number(bytes, index);
            push_token(&mut tokens, TokenKind::Number, &line[index..end]);
            index = end;
            previous_word = "";
            continue;
        }

        if is_ident_start(b) {
            let mut end = index + 1;
            while end < len && is_ident_continue(bytes[end]) {
                end += 1;
            }
            let ident = &line[index..end];
            let next_non_ws = bytes[end..]
                .iter()
                .copied()
                .find(|ch| !ch.is_ascii_whitespace());
            let kind = classify_identifier(ident, next_non_ws, previous_word);
            push_token(&mut tokens, kind, ident);
            previous_word = ident;
            index = end;
            continue;
        }

        if let Some(op_len) = match_operator(&bytes[index..]) {
            push_token(
                &mut tokens,
                TokenKind::Operator,
                &line[index..index + op_len],
            );
            index += op_len;
            previous_word = "";
            continue;
        }

        let char_len = if b.is_ascii() {
            1
        } else {
            line[index..].chars().next().map_or(1, char::len_utf8)
        };
        push_token(
            &mut tokens,
            TokenKind::Plain,
            &line[index..index + char_len],
        );
        if !b.is_ascii_whitespace() {
            previous_word = "";
        }
        index += char_len;
    }

    tokens
}

fn push_token(tokens: &mut Vec<(u8, String)>, kind: TokenKind, text: &str) {
    if text.is_empty() {
        return;
    }
    let kind_id = kind as u8;
    if let Some((last_kind, last_text)) = tokens.last_mut() {
        if *last_kind == kind_id {
            last_text.push_str(text);
            return;
        }
    }
    tokens.push((kind_id, text.to_owned()));
}

#[inline]
fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$'
}

#[inline]
fn is_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn scan_number(bytes: &[u8], start: usize) -> usize {
    let len = bytes.len();
    let mut end = start + 1;
    if bytes[start] == b'0'
        && end < len
        && matches!(bytes[end], b'x' | b'X' | b'o' | b'O' | b'b' | b'B')
    {
        let radix_start = end + 1;
        let mut cur = radix_start;
        while cur < len && bytes[cur].is_ascii_hexdigit() {
            cur += 1;
        }
        if cur > radix_start {
            if cur < len && bytes[cur] == b'n' {
                cur += 1;
            }
            return cur;
        }
    }

    while end < len && bytes[end].is_ascii_digit() {
        end += 1;
    }
    if end + 1 < len && bytes[end] == b'.' && bytes[end + 1].is_ascii_digit() {
        end += 2;
        while end < len && bytes[end].is_ascii_digit() {
            end += 1;
        }
    }
    if end < len && matches!(bytes[end], b'e' | b'E') {
        let mut exp = end + 1;
        if exp < len && matches!(bytes[exp], b'+' | b'-') {
            exp += 1;
        }
        let exp_digits = exp;
        while exp < len && bytes[exp].is_ascii_digit() {
            exp += 1;
        }
        if exp > exp_digits {
            end = exp;
        }
    }
    if end < len && (bytes[end] == b'n' || bytes[end] == b'N') {
        end += 1;
    }
    end
}

fn match_operator(rest: &[u8]) -> Option<usize> {
    if rest.len() >= 3 && (rest.starts_with(b"===") || rest.starts_with(b"!==")) {
        return Some(3);
    }
    if rest.len() >= 2 {
        for two in [
            b"=>", b"==", b"!=", b"<=", b">=", b"++", b"--", b"&&", b"||", b"??", b"?.", b"+=",
            b"-=", b"*=", b"/=",
        ] {
            if rest.starts_with(two) {
                return Some(2);
            }
        }
    }
    if matches!(
        rest[0],
        b'+' | b'-'
            | b'*'
            | b'/'
            | b'%'
            | b'='
            | b'&'
            | b'|'
            | b'^'
            | b'!'
            | b'~'
            | b'<'
            | b'>'
            | b'?'
            | b':'
    ) {
        Some(1)
    } else {
        None
    }
}

fn classify_identifier(ident: &str, next_non_ws: Option<u8>, previous_word: &str) -> TokenKind {
    if is_keyword(ident) {
        TokenKind::Keyword
    } else if is_builtin_type(ident) || ident.as_bytes()[0].is_ascii_uppercase() {
        if is_all_caps_constant(ident) {
            TokenKind::Constant
        } else {
            TokenKind::Type
        }
    } else if next_non_ws == Some(b'(') || previous_word == "function" {
        TokenKind::Function
    } else {
        TokenKind::Plain
    }
}

fn is_all_caps_constant(ident: &str) -> bool {
    let bytes = ident.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_uppercase()
        && bytes
            .iter()
            .all(|&b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

fn is_keyword(ident: &str) -> bool {
    matches!(
        ident,
        "as" | "async"
            | "await"
            | "break"
            | "case"
            | "catch"
            | "class"
            | "const"
            | "continue"
            | "default"
            | "delete"
            | "do"
            | "else"
            | "export"
            | "extends"
            | "finally"
            | "for"
            | "from"
            | "function"
            | "get"
            | "if"
            | "implements"
            | "import"
            | "in"
            | "instanceof"
            | "interface"
            | "let"
            | "new"
            | "of"
            | "private"
            | "protected"
            | "public"
            | "readonly"
            | "return"
            | "set"
            | "static"
            | "super"
            | "switch"
            | "this"
            | "throw"
            | "try"
            | "typeof"
            | "type"
            | "var"
            | "void"
            | "while"
            | "yield"
    )
}

fn is_builtin_type(ident: &str) -> bool {
    matches!(
        ident,
        "any"
            | "Array"
            | "bigint"
            | "boolean"
            | "Date"
            | "Error"
            | "Map"
            | "never"
            | "Number"
            | "object"
            | "Promise"
            | "Record"
            | "Set"
            | "string"
            | "unknown"
    )
}

#[cfg(test)]
mod tests {
    use super::{highlight_window, TokenKind};

    #[test]
    fn highlights_window_preserving_multiline_state() {
        let source = "/* header\ncomment */\nexport const MAX_COUNT = 42;\nexport function run() { return 'ok'; }\n";
        let page1 = highlight_window(source, 1, 2);
        assert_eq!(page1.total_lines, 4);
        assert!(page1.has_more);
        assert_eq!(page1.lines.len(), 2);
        assert_eq!(page1.lines[1].tokens[0].0, TokenKind::Comment as u8);

        let page2 = highlight_window(source, 3, 2);
        assert!(!page2.has_more);
        assert_eq!(page2.lines.len(), 2);
        assert!(page2.lines[0].is_import_or_export);
        assert_eq!(
            page2.lines[0].tokens[0],
            (TokenKind::Keyword as u8, "export".to_owned())
        );
        assert!(page2.lines[0]
            .tokens
            .iter()
            .any(|(kind, text)| *kind == TokenKind::Constant as u8 && text == "MAX_COUNT"));
        assert!(page2.lines[0]
            .tokens
            .iter()
            .any(|(kind, text)| *kind == TokenKind::Number as u8 && text == "42"));

        let past_end = highlight_window(source, 99, 20);
        assert!(past_end.lines.is_empty());
        assert!(!past_end.has_more);
    }
}
