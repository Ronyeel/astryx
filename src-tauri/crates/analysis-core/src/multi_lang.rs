//! Zero-dependency structural symbol and import extractors for non-JS/TS languages.
//!
//! Keeps binary size tiny and indexing fast on low-spec hardware while supporting
//! Rust, Python, Go, Java, C/C++, C#, and PHP alongside the Tree-sitter JS/TS engine.

use crate::{
    analyzer::{ImportReference, Symbol, SymbolKind},
    scanner::SourceLanguage,
};

pub(crate) fn extract_non_js_file(
    relative_path: &str,
    language: SourceLanguage,
    source: &str,
) -> (Vec<Symbol>, Vec<ImportReference>) {
    match language {
        SourceLanguage::Rust => extract_rust(relative_path, source),
        SourceLanguage::Python => extract_python(relative_path, source),
        SourceLanguage::Go => extract_go(relative_path, source),
        SourceLanguage::Java => extract_java(relative_path, source),
        SourceLanguage::Cpp => extract_cpp(relative_path, source),
        SourceLanguage::CSharp => extract_csharp(relative_path, source),
        SourceLanguage::Php => extract_php(relative_path, source),
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => (Vec::new(), Vec::new()),
    }
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn read_ident(s: &str) -> Option<&str> {
    let bytes = s.as_bytes();
    if bytes.is_empty() || !is_ident_start(bytes[0]) {
        return None;
    }
    let mut end = 1;
    while end < bytes.len() && is_ident_char(bytes[end]) {
        end += 1;
    }
    Some(&s[..end])
}

fn strip_c_line_comment(line: &str, in_block_comment: &mut bool) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    let mut in_string = false;
    let mut quote = 0u8;

    while i < bytes.len() {
        if *in_block_comment {
            if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                *in_block_comment = false;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if in_string {
            let b = bytes[i];
            out.push(b as char);
            if b == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1] as char);
                i += 2;
                continue;
            }
            if b == quote {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            in_string = true;
            quote = bytes[i];
            out.push(quote as char);
            i += 1;
            continue;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            break;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            *in_block_comment = true;
            i += 2;
            continue;
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

fn push_symbol(
    symbols: &mut Vec<Symbol>,
    relative_path: &str,
    name: &str,
    kind: SymbolKind,
    line: usize,
    exported: bool,
) {
    symbols.push(Symbol {
        name: name.to_owned(),
        kind,
        relative_path: relative_path.to_owned(),
        start_line: line,
        end_line: line,
        exported,
    });
}

fn extract_rust(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    let mut symbols = Vec::new();
    let mut imports = Vec::new();
    let mut in_block_comment = false;
    let mut brace_depth = 0usize;
    let mut impl_depth: Option<usize> = None;

    for (idx, raw_line) in source.lines().enumerate() {
        let line_no = idx + 1;
        let cleaned = strip_c_line_comment(raw_line, &mut in_block_comment);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let exported = trimmed.starts_with("pub ");
        let body = strip_rust_prefix(trimmed);

        if let Some(rest) = body.strip_prefix("mod ") {
            if let Some(mod_name) = read_ident(rest.trim_start()) {
                let after = rest.trim_start()[mod_name.len()..].trim_start();
                if after.starts_with(';') {
                    imports.push(ImportReference {
                        source: format!("mod:{mod_name}"),
                        relative_path: relative_path.to_owned(),
                        line: line_no,
                        re_export: exported,
                    });
                }
            }
        } else if let Some(rest) = body.strip_prefix("use ") {
            if let Some(path_part) = rest.split(';').next() {
                for expanded in expand_rust_use(path_part.trim()) {
                    imports.push(ImportReference {
                        source: expanded,
                        relative_path: relative_path.to_owned(),
                        line: line_no,
                        re_export: exported,
                    });
                }
            }
        } else if let Some(rest) = body.strip_prefix("fn ") {
            if let Some(name) = read_ident(rest.trim_start()) {
                let kind = if impl_depth.is_some() {
                    SymbolKind::Method
                } else {
                    SymbolKind::Function
                };
                push_symbol(&mut symbols, relative_path, name, kind, line_no, exported);
            }
        } else if let Some(rest) = body
            .strip_prefix("struct ")
            .or_else(|| body.strip_prefix("enum "))
            .or_else(|| body.strip_prefix("trait "))
        {
            if let Some(name) = read_ident(rest.trim_start()) {
                push_symbol(
                    &mut symbols,
                    relative_path,
                    name,
                    SymbolKind::Class,
                    line_no,
                    exported,
                );
            }
        } else if (body.starts_with("impl ") || body.starts_with("impl<"))
            && impl_depth.is_none()
            && cleaned.contains('{')
        {
            impl_depth = Some(brace_depth + 1);
        }

        for b in cleaned.bytes() {
            match b {
                b'{' => brace_depth += 1,
                b'}' => {
                    brace_depth = brace_depth.saturating_sub(1);
                    if let Some(depth) = impl_depth {
                        if brace_depth < depth {
                            impl_depth = None;
                        }
                    }
                }
                _ => {}
            }
        }
    }

    (symbols, imports)
}

fn strip_rust_prefix(mut s: &str) -> &str {
    loop {
        if let Some(rest) = s.strip_prefix("pub(") {
            if let Some(close) = rest.find(')') {
                s = rest[close + 1..].trim_start();
                continue;
            }
        }
        let next = s
            .strip_prefix("pub ")
            .or_else(|| s.strip_prefix("async "))
            .or_else(|| s.strip_prefix("unsafe "))
            .or_else(|| s.strip_prefix("const "))
            .or_else(|| s.strip_prefix("default "));
        match next {
            Some(rest) => s = rest.trim_start(),
            None => return s,
        }
    }
}

fn expand_rust_use(raw: &str) -> Vec<String> {
    let raw = raw.trim().trim_start_matches("::");
    if raw.is_empty() {
        return Vec::new();
    }
    if let (Some(open), Some(close)) = (raw.find('{'), raw.rfind('}')) {
        if open < close {
            let prefix = raw[..open].trim().trim_end_matches("::");
            return raw[open + 1..close]
                .split(',')
                .filter_map(|item| {
                    let clean = item.split(" as ").next()?.trim();
                    if clean.is_empty() || clean == "self" {
                        (!prefix.is_empty()).then(|| prefix.to_owned())
                    } else if prefix.is_empty() {
                        Some(clean.to_owned())
                    } else {
                        Some(format!("{prefix}::{clean}"))
                    }
                })
                .collect();
        }
    }
    let clean = raw.split(" as ").next().unwrap_or(raw).trim();
    if clean.is_empty() {
        Vec::new()
    } else {
        vec![clean.to_owned()]
    }
}

fn extract_python(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    let mut symbols = Vec::new();
    let mut imports = Vec::new();
    let mut in_triple_quote: Option<&str> = None;
    let mut class_indent: Option<usize> = None;

    for (idx, raw_line) in source.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed_start = raw_line.trim_start();
        if let Some(delim) = in_triple_quote {
            if trimmed_start.contains(delim) {
                in_triple_quote = None;
            }
            continue;
        }
        if trimmed_start.starts_with("\"\"\"") || trimmed_start.starts_with("'''") {
            let delim = &trimmed_start[..3];
            let rest = &trimmed_start[3..];
            if !rest.contains(delim) {
                in_triple_quote = Some(delim);
            }
            continue;
        }

        let code = raw_line.split('#').next().unwrap_or("");
        let trimmed = code.trim();
        if trimmed.is_empty() {
            continue;
        }

        let indent = code.len() - code.trim_start().len();
        if let Some(ci) = class_indent {
            if indent <= ci {
                class_indent = None;
            }
        }

        if let Some(rest) = trimmed.strip_prefix("class ") {
            if let Some(name) = read_ident(rest.trim_start()) {
                push_symbol(
                    &mut symbols,
                    relative_path,
                    name,
                    SymbolKind::Class,
                    line_no,
                    !name.starts_with('_'),
                );
                class_indent = Some(indent);
            }
        } else if let Some(rest) = trimmed
            .strip_prefix("async def ")
            .or_else(|| trimmed.strip_prefix("def "))
        {
            if let Some(name) = read_ident(rest.trim_start()) {
                let kind = if class_indent.is_some() {
                    SymbolKind::Method
                } else {
                    SymbolKind::Function
                };
                push_symbol(
                    &mut symbols,
                    relative_path,
                    name,
                    kind,
                    line_no,
                    !name.starts_with('_'),
                );
            }
        } else if let Some(rest) = trimmed.strip_prefix("from ") {
            if let Some((module, _)) = rest.split_once(" import ") {
                let module = module.trim();
                if !module.is_empty() {
                    imports.push(ImportReference {
                        source: module.to_owned(),
                        relative_path: relative_path.to_owned(),
                        line: line_no,
                        re_export: false,
                    });
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("import ") {
            for item in rest.split(',') {
                let module = item.split(" as ").next().unwrap_or("").trim();
                if !module.is_empty() {
                    imports.push(ImportReference {
                        source: module.to_owned(),
                        relative_path: relative_path.to_owned(),
                        line: line_no,
                        re_export: false,
                    });
                }
            }
        }
    }

    (symbols, imports)
}

fn extract_go(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    let mut symbols = Vec::new();
    let mut imports = Vec::new();
    let mut in_block_comment = false;
    let mut in_import_block = false;

    for (idx, raw_line) in source.lines().enumerate() {
        let line_no = idx + 1;
        let cleaned = strip_c_line_comment(raw_line, &mut in_block_comment);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            continue;
        }

        if in_import_block {
            if trimmed.starts_with(')') {
                in_import_block = false;
                continue;
            }
            if let Some(quoted) = extract_quoted_string(trimmed) {
                imports.push(ImportReference {
                    source: quoted.to_owned(),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            }
            continue;
        }

        if trimmed.starts_with("import (") || trimmed == "import (" {
            in_import_block = true;
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("import ") {
            if let Some(quoted) = extract_quoted_string(rest) {
                imports.push(ImportReference {
                    source: quoted.to_owned(),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            }
        } else if let Some(rest) = trimmed.strip_prefix("func ") {
            let rest = rest.trim_start();
            if let Some(after_recv) = rest.strip_prefix('(').and_then(|s| s.split_once(')')) {
                if let Some(name) = read_ident(after_recv.1.trim_start()) {
                    let exported = name.as_bytes()[0].is_ascii_uppercase();
                    push_symbol(
                        &mut symbols,
                        relative_path,
                        name,
                        SymbolKind::Method,
                        line_no,
                        exported,
                    );
                }
            } else if let Some(name) = read_ident(rest) {
                let exported = name.as_bytes()[0].is_ascii_uppercase();
                push_symbol(
                    &mut symbols,
                    relative_path,
                    name,
                    SymbolKind::Function,
                    line_no,
                    exported,
                );
            }
        } else if let Some(rest) = trimmed.strip_prefix("type ") {
            if let Some(name) = read_ident(rest.trim_start()) {
                let after = rest.trim_start()[name.len()..].trim_start();
                if after.starts_with("struct") || after.starts_with("interface") {
                    let exported = name.as_bytes()[0].is_ascii_uppercase();
                    push_symbol(
                        &mut symbols,
                        relative_path,
                        name,
                        SymbolKind::Class,
                        line_no,
                        exported,
                    );
                }
            }
        }
    }

    (symbols, imports)
}

fn extract_java(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    extract_oop_c_family(
        relative_path,
        source,
        "import ",
        &["class ", "interface ", "enum ", "record "],
    )
}

fn extract_csharp(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    extract_oop_c_family(
        relative_path,
        source,
        "using ",
        &["class ", "interface ", "struct ", "record ", "enum "],
    )
}

fn extract_oop_c_family(
    relative_path: &str,
    source: &str,
    import_prefix: &str,
    type_keywords: &[&str],
) -> (Vec<Symbol>, Vec<ImportReference>) {
    let mut symbols = Vec::new();
    let mut imports = Vec::new();
    let mut in_block_comment = false;

    for (idx, raw_line) in source.lines().enumerate() {
        let line_no = idx + 1;
        let cleaned = strip_c_line_comment(raw_line, &mut in_block_comment);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix(import_prefix) {
            let spec = rest
                .trim_start_matches("static ")
                .split(';')
                .next()
                .unwrap_or("")
                .trim();
            if !spec.is_empty() && !spec.contains('(') {
                imports.push(ImportReference {
                    source: spec.to_owned(),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            }
            continue;
        }

        let exported = trimmed.contains("public ");
        let mut matched_type = false;
        for kw in type_keywords {
            if let Some(pos) = trimmed.find(kw) {
                let before = &trimmed[..pos];
                if before.is_empty() || before.ends_with(' ') {
                    if let Some(name) = read_ident(trimmed[pos + kw.len()..].trim_start()) {
                        push_symbol(
                            &mut symbols,
                            relative_path,
                            name,
                            SymbolKind::Class,
                            line_no,
                            exported,
                        );
                        matched_type = true;
                        break;
                    }
                }
            }
        }
        if matched_type {
            continue;
        }

        if let Some(name) = extract_c_style_method_name(trimmed) {
            push_symbol(
                &mut symbols,
                relative_path,
                name,
                SymbolKind::Method,
                line_no,
                exported,
            );
        }
    }

    (symbols, imports)
}

fn extract_cpp(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    let mut symbols = Vec::new();
    let mut imports = Vec::new();
    let mut in_block_comment = false;

    for (idx, raw_line) in source.lines().enumerate() {
        let line_no = idx + 1;
        let cleaned = strip_c_line_comment(raw_line, &mut in_block_comment);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("#include") {
            let rest = rest.trim_start();
            if let Some(quoted) = extract_quoted_string(rest) {
                imports.push(ImportReference {
                    source: format!("./{quoted}"),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            } else if let Some(inner) = rest.strip_prefix('<').and_then(|s| s.split('>').next()) {
                imports.push(ImportReference {
                    source: inner.to_owned(),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            }
            continue;
        }

        for kw in ["class ", "struct "] {
            if let Some(rest) = trimmed.strip_prefix(kw) {
                if let Some(name) = read_ident(rest.trim_start()) {
                    push_symbol(
                        &mut symbols,
                        relative_path,
                        name,
                        SymbolKind::Class,
                        line_no,
                        true,
                    );
                }
            }
        }

        if let Some(name) = extract_c_style_method_name(trimmed) {
            push_symbol(
                &mut symbols,
                relative_path,
                name,
                SymbolKind::Function,
                line_no,
                !trimmed.starts_with("static "),
            );
        }
    }

    (symbols, imports)
}

fn extract_php(relative_path: &str, source: &str) -> (Vec<Symbol>, Vec<ImportReference>) {
    let mut symbols = Vec::new();
    let mut imports = Vec::new();
    let mut in_block_comment = false;

    for (idx, raw_line) in source.lines().enumerate() {
        let line_no = idx + 1;
        let cleaned = strip_c_line_comment(raw_line, &mut in_block_comment);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("use ") {
            let spec = rest
                .split(';')
                .next()
                .unwrap_or("")
                .split(" as ")
                .next()
                .unwrap_or("")
                .trim();
            if !spec.is_empty() && !spec.contains('(') {
                imports.push(ImportReference {
                    source: spec.to_owned(),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            }
            continue;
        }
        if trimmed.starts_with("require") || trimmed.starts_with("include") {
            if let Some(quoted) = extract_quoted_string(trimmed) {
                imports.push(ImportReference {
                    source: quoted.to_owned(),
                    relative_path: relative_path.to_owned(),
                    line: line_no,
                    re_export: false,
                });
            }
            continue;
        }

        let exported = !trimmed.contains("private ") && !trimmed.contains("protected ");
        for kw in ["class ", "interface ", "trait "] {
            if let Some(pos) = trimmed.find(kw) {
                if pos == 0 || trimmed[..pos].ends_with(' ') {
                    if let Some(name) = read_ident(trimmed[pos + kw.len()..].trim_start()) {
                        push_symbol(
                            &mut symbols,
                            relative_path,
                            name,
                            SymbolKind::Class,
                            line_no,
                            exported,
                        );
                    }
                }
            }
        }
        if let Some(pos) = trimmed.find("function ") {
            if pos == 0 || trimmed[..pos].ends_with(' ') {
                if let Some(name) = read_ident(trimmed[pos + "function ".len()..].trim_start()) {
                    let kind = if trimmed.contains("public ")
                        || trimmed.contains("private ")
                        || trimmed.contains("protected ")
                    {
                        SymbolKind::Method
                    } else {
                        SymbolKind::Function
                    };
                    push_symbol(&mut symbols, relative_path, name, kind, line_no, exported);
                }
            }
        }
    }

    (symbols, imports)
}

fn extract_quoted_string(s: &str) -> Option<&str> {
    for quote in ['"', '\''] {
        if let Some(start) = s.find(quote) {
            let rest = &s[start + 1..];
            if let Some(end) = rest.find(quote) {
                if end > 0 {
                    return Some(&rest[..end]);
                }
            }
        }
    }
    None
}

fn extract_c_style_method_name(trimmed: &str) -> Option<&str> {
    if !trimmed.ends_with('{') || trimmed.starts_with('#') {
        return None;
    }
    let paren = trimmed.find('(')?;
    let before = trimmed[..paren].trim_end();
    if before.is_empty() || before.contains('=') || before.contains(';') {
        return None;
    }
    let name_start = before
        .rfind(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .map(|i| i + 1)
        .unwrap_or(0);
    let name = &before[name_start..];
    if name.is_empty() || !is_ident_start(name.as_bytes()[0]) {
        return None;
    }
    if matches!(
        name,
        "if" | "for" | "while" | "switch" | "catch" | "return" | "else" | "synchronized" | "using"
    ) {
        return None;
    }
    Some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_rust_symbols_and_imports() {
        let src = r#"
mod helpers;
use crate::db::Connection;

pub struct Server {}
pub async fn start_server() {}
fn private_helper() {}
"#;
        let (symbols, imports) = extract_non_js_file("src/main.rs", SourceLanguage::Rust, src);
        let names: Vec<&str> = symbols.iter().map(|s| s.name.as_str()).collect();
        assert!(names.contains(&"Server"));
        assert!(names.contains(&"start_server"));
        assert!(names.contains(&"private_helper"));
        assert!(symbols
            .iter()
            .any(|s| s.name == "start_server" && s.exported));
        assert!(symbols
            .iter()
            .any(|s| s.name == "private_helper" && !s.exported));
        assert!(imports.iter().any(|i| i.source.contains("helpers")));
        assert!(imports.iter().any(|i| i.source.contains("crate::db")));
    }

    #[test]
    fn extracts_python_symbols_and_imports() {
        let src = r#"
import os
from services.sim import run_sim

class Engine:
    def step(self):
        pass

def _internal():
    pass
"#;
        let (symbols, imports) = extract_non_js_file("src/server.py", SourceLanguage::Python, src);
        assert!(symbols
            .iter()
            .any(|s| s.name == "Engine" && s.kind == SymbolKind::Class && s.exported));
        assert!(symbols.iter().any(|s| s.name == "step"));
        assert!(symbols.iter().any(|s| s.name == "_internal" && !s.exported));
        assert!(imports.iter().any(|i| i.source == "os"));
        assert!(imports.iter().any(|i| i.source == "services.sim"));
    }

    #[test]
    fn extracts_go_java_cpp_csharp_and_php() {
        let (go_syms, go_imps) = extract_non_js_file(
            "cmd/main.go",
            SourceLanguage::Go,
            "package main\nimport \"fmt\"\ntype Router struct{}\nfunc Handle() {}\n",
        );
        assert!(go_syms.iter().any(|s| s.name == "Router" && s.exported));
        assert!(go_syms.iter().any(|s| s.name == "Handle" && s.exported));
        assert!(go_imps.iter().any(|i| i.source == "fmt"));

        let (java_syms, java_imps) = extract_non_js_file(
            "src/App.java",
            SourceLanguage::Java,
            "import com.acme.Core;\npublic class App {\n  public void run() {\n  }\n}\n",
        );
        assert!(java_syms.iter().any(|s| s.name == "App" && s.exported));
        assert!(java_syms.iter().any(|s| s.name == "run"));
        assert!(java_imps.iter().any(|i| i.source == "com.acme.Core"));

        let (cpp_syms, cpp_imps) = extract_non_js_file(
            "src/engine.cpp",
            SourceLanguage::Cpp,
            "#include \"engine.h\"\nclass Engine {};\nint run_loop() {\n  return 0;\n}\n",
        );
        assert!(cpp_syms.iter().any(|s| s.name == "Engine"));
        assert!(cpp_syms.iter().any(|s| s.name == "run_loop"));
        assert!(cpp_imps.iter().any(|i| i.source == "./engine.h"));

        let (cs_syms, cs_imps) = extract_non_js_file(
            "src/Program.cs",
            SourceLanguage::CSharp,
            "using System.IO;\npublic class Program {\n  public void Main() {\n  }\n}\n",
        );
        assert!(cs_syms.iter().any(|s| s.name == "Program" && s.exported));
        assert!(cs_syms.iter().any(|s| s.name == "Main"));
        assert!(cs_imps.iter().any(|i| i.source == "System.IO"));

        let (php_syms, php_imps) = extract_non_js_file(
            "src/index.php",
            SourceLanguage::Php,
            "<?php\nuse App\\Router;\nrequire_once './boot.php';\nclass Kernel {}\nfunction boot() {}\n",
        );
        assert!(php_syms.iter().any(|s| s.name == "Kernel"));
        assert!(php_syms.iter().any(|s| s.name == "boot"));
        assert!(php_imps.iter().any(|i| i.source == "App\\Router"));
        assert!(php_imps.iter().any(|i| i.source == "./boot.php"));
    }
}
