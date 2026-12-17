//! Symbol-level call extraction and cross-file call graph resolution.
//!
//! Extracts raw call sites during per-file analysis (Tree-sitter AST for
//! TypeScript/JavaScript, lightweight lexical call scanning for Rust, Python,
//! Go, Java, C/C++, C#, and PHP), attributes each call to its innermost
//! enclosing symbol, and resolves callees deterministically against local
//! symbols, direct imports, 1-hop barrel re-exports, and unique exports.

use std::collections::{HashMap, HashSet};

use tree_sitter::Node;

use crate::{
    analyzer::Symbol,
    dependency::{DependencyReport, ImportResolution},
};

pub const MAX_RAW_CALLS_PER_FILE: usize = 600;
pub const MAX_CALL_EDGES: usize = 60_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RawCallSite {
    pub caller_path: String,
    pub caller_symbol: String,
    pub callee_name: String,
    pub line: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallEdge {
    pub caller_path: String,
    pub caller_symbol: String,
    pub callee_path: String,
    pub callee_symbol: String,
    pub line: usize,
}

/// Returns the innermost symbol in `symbols` whose `[start_line..=end_line]`
/// span encloses `line`, or `"<module>"` for top-level calls.
pub fn attribute_caller_symbol(symbols: &[Symbol], line: usize) -> &str {
    let mut best: Option<(&str, usize)> = None;
    for sym in symbols {
        if line >= sym.start_line && line <= sym.end_line {
            let span = sym.end_line.saturating_sub(sym.start_line);
            match best {
                Some((_, best_span)) if span >= best_span => {}
                _ => best = Some((sym.name.as_str(), span)),
            }
        }
    }
    best.map(|(name, _)| name).unwrap_or("<module>")
}

/// Extracts a callee identifier name from a JS/TS Tree-sitter `call_expression`
/// or `new_expression` node.
pub fn extract_js_call_name(node: Node<'_>, kind: &str, source: &[u8]) -> Option<String> {
    let target = match kind {
        "call_expression" => node.child_by_field_name("function")?,
        "new_expression" => node.child_by_field_name("constructor")?,
        _ => return None,
    };

    let raw_name = match target.kind() {
        "identifier" | "type_identifier" => target.utf8_text(source).ok()?,
        "member_expression" => {
            let prop = target.child_by_field_name("property")?;
            prop.utf8_text(source).ok()?
        }
        _ => return None,
    };

    let name = raw_name.trim();
    if is_valid_callee_name(name) {
        Some(name.to_owned())
    } else {
        None
    }
}

/// Lightweight lexical call-site extractor for non-JS languages (Rust, Python,
/// Go, Java, C/C++, C#, PHP). Skips single-line comments, string literals, and
/// language keywords.
pub fn extract_non_js_calls(
    relative_path: &str,
    source_text: &str,
    symbols: &[Symbol],
) -> Vec<RawCallSite> {
    let mut calls = Vec::new();
    for (idx, raw_line) in source_text.lines().enumerate() {
        if calls.len() >= MAX_RAW_CALLS_PER_FILE {
            break;
        }
        let line_no = idx + 1;
        let trimmed = raw_line.trim_start();
        if trimmed.starts_with("//")
            || trimmed.starts_with('#')
            || trimmed.starts_with("/*")
            || trimmed.starts_with('*')
        {
            continue;
        }
        let code_part = strip_inline_comment(raw_line);
        let bytes = code_part.as_bytes();
        let len = bytes.len();
        let mut i = 0usize;
        let mut in_single = false;
        let mut in_double = false;

        while i < len {
            let b = bytes[i];
            if b == b'\\' && (in_single || in_double) {
                i += 2;
                continue;
            }
            if b == b'"' && !in_single {
                in_double = !in_double;
                i += 1;
                continue;
            }
            if b == b'\'' && !in_double {
                in_single = !in_single;
                i += 1;
                continue;
            }
            if in_single || in_double {
                i += 1;
                continue;
            }
            if is_ident_start(b) {
                let start = i;
                i += 1;
                while i < len && is_ident_continue(bytes[i]) {
                    i += 1;
                }
                let ident = &code_part[start..i];
                // Look ahead past optional whitespace or turbofish `::<...>` to `(`
                let mut look = i;
                while look < len && bytes[look].is_ascii_whitespace() {
                    look += 1;
                }
                if look < len && bytes[look] == b'(' {
                    // Skip definition lines (e.g. `fn foo(`, `def foo(`, `func foo(`)
                    let before = code_part[..start].trim_end();
                    let is_def = before.ends_with("fn")
                        || before.ends_with("def")
                        || before.ends_with("func")
                        || before.ends_with("function")
                        || before.ends_with("class")
                        || before.ends_with("struct");
                    if !is_def && is_valid_callee_name(ident) {
                        let caller_symbol = attribute_caller_symbol(symbols, line_no).to_owned();
                        calls.push(RawCallSite {
                            caller_path: relative_path.to_owned(),
                            caller_symbol,
                            callee_name: ident.to_owned(),
                            line: line_no,
                        });
                        if calls.len() >= MAX_RAW_CALLS_PER_FILE {
                            break;
                        }
                    }
                }
                continue;
            }
            i += 1;
        }
    }
    calls
}

/// Resolves raw call sites into deterministic cross-file and intra-file `CallEdge`s.
pub fn resolve_calls(
    raw_calls: &[RawCallSite],
    symbols: &[Symbol],
    dependencies: &DependencyReport,
) -> Vec<CallEdge> {
    // 1. Symbols indexed by file -> name -> &Symbol
    let mut symbols_by_file: HashMap<&str, HashMap<&str, &Symbol>> = HashMap::new();
    let mut exported_counts: HashMap<&str, usize> = HashMap::new();
    let mut exported_first: HashMap<&str, &Symbol> = HashMap::new();

    for sym in symbols {
        symbols_by_file
            .entry(sym.relative_path.as_str())
            .or_default()
            .entry(sym.name.as_str())
            .or_insert(sym);
        if sym.exported {
            *exported_counts.entry(sym.name.as_str()).or_insert(0) += 1;
            exported_first.entry(sym.name.as_str()).or_insert(sym);
        }
    }

    // 2. Direct imported files and 1-hop re-export barrel targets
    let mut direct_imports: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut re_exports: HashMap<&str, Vec<&str>> = HashMap::new();
    for resolved in &dependencies.imports {
        if resolved.resolution != ImportResolution::Internal {
            continue;
        }
        let Some(target) = resolved.target_path.as_deref() else {
            continue;
        };
        direct_imports
            .entry(resolved.relative_path.as_str())
            .or_default()
            .push(target);
        if resolved.re_export {
            re_exports
                .entry(resolved.relative_path.as_str())
                .or_default()
                .push(target);
        }
    }

    let mut edges = Vec::new();
    let mut seen: HashSet<(String, String, String, String)> = HashSet::new();

    for call in raw_calls {
        if edges.len() >= MAX_CALL_EDGES {
            break;
        }
        let target_sym = resolve_single_call(
            call,
            &symbols_by_file,
            &direct_imports,
            &re_exports,
            &exported_counts,
            &exported_first,
        );
        let Some(callee) = target_sym else {
            continue;
        };
        // Skip trivial self-reference on the exact declaration line or direct self-loop
        if callee.relative_path == call.caller_path && callee.name == call.caller_symbol {
            continue;
        }
        let key = (
            call.caller_path.clone(),
            call.caller_symbol.clone(),
            callee.relative_path.clone(),
            callee.name.clone(),
        );
        if seen.insert(key) {
            edges.push(CallEdge {
                caller_path: call.caller_path.clone(),
                caller_symbol: call.caller_symbol.clone(),
                callee_path: callee.relative_path.clone(),
                callee_symbol: callee.name.clone(),
                line: call.line,
            });
        }
    }

    edges.sort_by(|a, b| {
        a.caller_path
            .cmp(&b.caller_path)
            .then_with(|| a.caller_symbol.cmp(&b.caller_symbol))
            .then_with(|| a.callee_path.cmp(&b.callee_path))
            .then_with(|| a.callee_symbol.cmp(&b.callee_symbol))
            .then_with(|| a.line.cmp(&b.line))
    });
    edges
}

fn resolve_single_call<'a>(
    call: &RawCallSite,
    symbols_by_file: &HashMap<&'a str, HashMap<&'a str, &'a Symbol>>,
    direct_imports: &HashMap<&'a str, Vec<&'a str>>,
    re_exports: &HashMap<&'a str, Vec<&'a str>>,
    exported_counts: &HashMap<&'a str, usize>,
    exported_first: &HashMap<&'a str, &'a Symbol>,
) -> Option<&'a Symbol> {
    let name = call.callee_name.as_str();

    // Tier 1: Direct imported file's exported symbol
    if let Some(targets) = direct_imports.get(call.caller_path.as_str()) {
        for target_path in targets {
            if let Some(sym) = symbols_by_file
                .get(target_path)
                .and_then(|file_syms| file_syms.get(name))
            {
                if sym.exported {
                    return Some(sym);
                }
            }
        }
        // Tier 2: 1-hop barrel re-export target
        for barrel_path in targets {
            if let Some(re_targets) = re_exports.get(barrel_path) {
                for leaf_path in re_targets {
                    if let Some(sym) = symbols_by_file
                        .get(leaf_path)
                        .and_then(|file_syms| file_syms.get(name))
                    {
                        if sym.exported {
                            return Some(sym);
                        }
                    }
                }
            }
        }
    }

    // Tier 3: Same-file symbol
    if let Some(sym) = symbols_by_file
        .get(call.caller_path.as_str())
        .and_then(|file_syms| file_syms.get(name))
    {
        return Some(sym);
    }

    // Tier 4: Globally unique exported symbol (zero ambiguity across the repo)
    if exported_counts.get(name).copied() == Some(1) {
        return exported_first.get(name).copied();
    }

    None
}

fn strip_inline_comment(line: &str) -> &str {
    // Simple conservative strip for `//` outside quotes
    let bytes = line.as_bytes();
    let mut in_double = false;
    let mut in_single = false;
    let mut i = 0;
    while i + 1 < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && (in_double || in_single) {
            i += 2;
            continue;
        }
        if b == b'"' && !in_single {
            in_double = !in_double;
        } else if b == b'\'' && !in_double {
            in_single = !in_single;
        } else if !in_double && !in_single && b == b'/' && bytes[i + 1] == b'/' {
            return &line[..i];
        }
        i += 1;
    }
    line
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_valid_callee_name(name: &str) -> bool {
    if name.len() < 2 || name.len() > 80 {
        return false;
    }
    !matches!(
        name,
        "if" | "for"
            | "while"
            | "switch"
            | "match"
            | "return"
            | "catch"
            | "sizeof"
            | "typeof"
            | "super"
            | "this"
            | "self"
            | "Self"
            | "Some"
            | "None"
            | "Ok"
            | "Err"
            | "Vec"
            | "String"
            | "Box"
            | "Arc"
            | "log"
            | "warn"
            | "error"
            | "info"
            | "debug"
            | "map"
            | "filter"
            | "forEach"
            | "reduce"
            | "find"
            | "some"
            | "every"
            | "push"
            | "pop"
            | "slice"
            | "splice"
            | "join"
            | "split"
            | "trim"
            | "replace"
            | "includes"
            | "startsWith"
            | "endsWith"
            | "toLowerCase"
            | "toUpperCase"
            | "toString"
            | "valueOf"
            | "hasOwnProperty"
            | "keys"
            | "values"
            | "entries"
            | "from"
            | "isArray"
            | "stringify"
            | "parse"
            | "len"
            | "is_empty"
            | "clone"
            | "to_owned"
            | "to_string"
            | "unwrap"
            | "expect"
            | "iter"
            | "into_iter"
            | "collect"
            | "as_str"
            | "print"
            | "println"
            | "format"
            | "assert"
            | "assert_eq"
            | "require"
            | "import"
            | "useState"
            | "useEffect"
            | "useMemo"
            | "useCallback"
            | "useRef"
            | "useContext"
            | "setTimeout"
            | "clearTimeout"
            | "setInterval"
            | "clearInterval"
            | "fetch"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        analyzer::{Symbol, SymbolKind},
        dependency::{AnalyzedImport, DependencyReport, ImportResolution},
    };

    fn sym(path: &str, name: &str, start: usize, end: usize, exported: bool) -> Symbol {
        Symbol {
            name: name.to_owned(),
            kind: SymbolKind::Function,
            relative_path: path.to_owned(),
            start_line: start,
            end_line: end,
            exported,
        }
    }

    #[test]
    fn resolves_direct_imported_barrel_and_same_file_calls() {
        let symbols = vec![
            sym("src/app.ts", "handleLogin", 1, 20, true),
            sym("src/app.ts", "formatUser", 22, 30, false),
            sym("src/auth/index.ts", "dummy", 1, 2, false),
            sym("src/auth/service.ts", "verifyToken", 1, 15, true),
        ];
        let dependencies = DependencyReport {
            imports: vec![
                AnalyzedImport {
                    source: "./auth".to_owned(),
                    relative_path: "src/app.ts".to_owned(),
                    line: 1,
                    re_export: false,
                    resolution: ImportResolution::Internal,
                    target_path: Some("src/auth/index.ts".to_owned()),
                },
                AnalyzedImport {
                    source: "./service".to_owned(),
                    relative_path: "src/auth/index.ts".to_owned(),
                    line: 1,
                    re_export: true,
                    resolution: ImportResolution::Internal,
                    target_path: Some("src/auth/service.ts".to_owned()),
                },
            ],
            ..DependencyReport::default()
        };
        let raw_calls = vec![
            RawCallSite {
                caller_path: "src/app.ts".to_owned(),
                caller_symbol: "handleLogin".to_owned(),
                callee_name: "verifyToken".to_owned(),
                line: 8,
            },
            RawCallSite {
                caller_path: "src/app.ts".to_owned(),
                caller_symbol: "handleLogin".to_owned(),
                callee_name: "formatUser".to_owned(),
                line: 10,
            },
        ];

        let edges = resolve_calls(&raw_calls, &symbols, &dependencies);
        assert_eq!(edges.len(), 2);
        assert!(edges.iter().any(|e| {
            e.caller_path == "src/app.ts"
                && e.caller_symbol == "handleLogin"
                && e.callee_path == "src/auth/service.ts"
                && e.callee_symbol == "verifyToken"
        }));
        assert!(edges.iter().any(|e| {
            e.caller_path == "src/app.ts"
                && e.caller_symbol == "handleLogin"
                && e.callee_path == "src/app.ts"
                && e.callee_symbol == "formatUser"
        }));
    }

    #[test]
    fn extracts_non_js_calls_and_attributes_enclosing_symbol() {
        let src = "pub fn handle() {\n    validate_input(x);\n}\n";
        let syms = vec![sym("src/main.rs", "handle", 1, 3, true)];
        let calls = extract_non_js_calls("src/main.rs", src, &syms);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].caller_symbol, "handle");
        assert_eq!(calls[0].callee_name, "validate_input");
        assert_eq!(calls[0].line, 2);
    }
}
