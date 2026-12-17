//! Compact prompt/context builder and response parser for Gemini requests.
//!
//! Serializes graph nodes, edges, symbols, cycles, and source excerpts into a
//! token-efficient format and tracks the exact set of valid paths and line
//! numbers used to verify citations before returning them to the UI.

use serde_json::{json, Value};

const MAX_SOURCE_CONTEXT_LINES: usize = 200;
const MAX_GRAPH_NODES: usize = 160;
const MAX_GRAPH_EDGES: usize = 240;
const MAX_CONTEXT_SYMBOLS: usize = 90;

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GeminiDraft {
    #[serde(default)]
    pub explanation: String,
    #[serde(default)]
    pub suggestions: Vec<super::GeminiSuggestion>,
    #[serde(default)]
    pub citations: Vec<super::GeminiCitation>,
}

pub(super) struct SourceExcerpt {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn make_context(
    graph: &crate::analysis_store::AnalysisGraphSnapshot,
    symbols: &[crate::analysis_store::AnalysisSymbolItem],
    cycles: &[Vec<String>],
    source_excerpts: &[(SourceExcerpt, usize)],
    uncommitted: &crate::live_watch::UncommittedChanges,
    symbol_calls: &[crate::call_graph::CallEdgeRecord],
    selected_path: Option<&str>,
    selected_folder: Option<&str>,
    focus_summary: Option<&str>,
) -> (
    String,
    std::collections::HashSet<String>,
    std::collections::HashSet<(String, usize)>,
) {
    let mut context = String::with_capacity(8 * 1024);
    let mut valid_paths = std::collections::HashSet::new();
    let mut valid_citations = std::collections::HashSet::new();

    context.push_str(&format!(
        "SUMMARY: total_files={}, total_internal_edges={}, cycles_sampled={}\n",
        graph.total_nodes,
        graph.total_edges,
        cycles.len()
    ));
    if let Some(focus) = focus_summary {
        context.push_str(&format!("USER_LOCATION: {focus}\n"));
    } else if let Some(path) = selected_path {
        context.push_str(&format!("USER_LOCATION: inspecting file {path}\n"));
    } else if let Some(folder) = selected_folder {
        context.push_str(&format!("USER_LOCATION: inspecting folder {folder}/\n"));
    } else {
        context.push_str("USER_LOCATION: viewing whole repository architecture overview\n");
    }

    context.push_str("\nFILES (path | lang | in | out | KB):\n");
    for node in graph.nodes.iter().take(MAX_GRAPH_NODES) {
        valid_paths.insert(node.relative_path.clone());
        let lang = match node.language.as_str() {
            "typescript" => "ts",
            "javascript" => "js",
            "rust" => "rs",
            "python" => "py",
            "go" => "go",
            "java" => "java",
            "cpp" => "cpp",
            "csharp" => "cs",
            "php" => "php",
            other => other,
        };
        let kb = (node.size_bytes + 512) / 1024;
        context.push_str(&format!(
            "{} | {} | {} | {} | {}KB\n",
            node.relative_path, lang, node.in_degree, node.out_degree, kb
        ));
    }

    context.push_str("\nEDGES (from:line -> to):\n");
    for edge in graph.edges.iter().take(MAX_GRAPH_EDGES) {
        valid_paths.insert(edge.from_path.clone());
        valid_paths.insert(edge.to_path.clone());
        if let Ok(line) = usize::try_from(edge.line) {
            valid_citations.insert((edge.from_path.clone(), line));
        }
        let kind = if edge.re_export { "re-export" } else { "->" };
        context.push_str(&format!(
            "{}:{} {} {}\n",
            edge.from_path, edge.line, kind, edge.to_path
        ));
    }

    if !symbols.is_empty() {
        context.push_str("\nKEY SYMBOLS (path:line | kind | name | exported):\n");
        for symbol in symbols.iter().take(MAX_CONTEXT_SYMBOLS) {
            valid_paths.insert(symbol.relative_path.clone());
            if let Ok(line) = usize::try_from(symbol.start_line) {
                valid_citations.insert((symbol.relative_path.clone(), line));
            }
            let exp = if symbol.exported { "exp" } else { "local" };
            context.push_str(&format!(
                "{}:{} | {} | {} | {}\n",
                symbol.relative_path, symbol.start_line, symbol.kind, symbol.name, exp
            ));
        }
    }

    if !symbol_calls.is_empty() {
        context.push_str("\nSYMBOL CALL GRAPH (caller -> callee @ line):\n");
        for call in symbol_calls.iter().take(40) {
            valid_paths.insert(call.caller_path.clone());
            valid_paths.insert(call.callee_path.clone());
            if let Ok(line) = usize::try_from(call.line) {
                valid_citations.insert((call.caller_path.clone(), line));
            }
            context.push_str(&format!(
                "{}::{} -> {}::{} (L{})\n",
                call.caller_path,
                call.caller_symbol,
                call.callee_path,
                call.callee_symbol,
                call.line
            ));
        }
    }

    if !cycles.is_empty() {
        context.push_str("\nCIRCULAR DEPENDENCIES:\n");
        for (idx, group) in cycles.iter().enumerate() {
            for path in group {
                valid_paths.insert(path.clone());
            }
            context.push_str(&format!("cycle_{}: {}\n", idx + 1, group.join(" <-> ")));
        }
    }

    if !uncommitted.is_empty() {
        context.push_str("\nUNCOMMITTED / PRE-COMMIT WORKING TREE CHANGES (live on disk):\n");
        for line in &uncommitted.status_lines {
            context.push_str(&format!("{line}\n"));
        }
        for path in &uncommitted.changed_files {
            valid_paths.insert(path.clone());
        }
        if !uncommitted.diff_excerpt.trim().is_empty() {
            context.push_str("\nPRE-COMMIT DIFF (git diff HEAD):\n");
            context.push_str(uncommitted.diff_excerpt.trim_end());
            context.push('\n');
            if uncommitted.diff_truncated {
                context.push_str("... [diff truncated]\n");
            }
        }
    }

    for (source, max_lines) in source_excerpts {
        valid_paths.insert(source.path.clone());
        let label = if Some(source.path.as_str()) == selected_path {
            "SELECTED SOURCE"
        } else {
            "ROOT ENTRY EXCERPT"
        };
        let cap = (*max_lines).min(MAX_SOURCE_CONTEXT_LINES);
        context.push_str(&format!("\n{label} ({}):\n", source.path));
        let mut line_count = 0usize;
        for (index, line) in source.content.lines().enumerate() {
            if index >= cap {
                break;
            }
            let line_number = index + 1;
            valid_citations.insert((source.path.clone(), line_number));
            context.push_str(&format!("{line_number}: {line}\n"));
            line_count = line_number;
        }
        if source.truncated || source.content.lines().nth(line_count).is_some() {
            context.push_str("[Excerpt truncated]\n");
        }
    }

    (context, valid_paths, valid_citations)
}

pub(super) fn make_prompt(
    mode: &str,
    question: &str,
    selected_path: Option<&str>,
    selected_folder: Option<&str>,
    focus_summary: Option<&str>,
    context: &str,
) -> String {
    let location_hint = focus_summary
        .map(|summary| format!("The user is currently {summary}. Ground your answer in this part of the codebase first.\n"))
        .unwrap_or_default();
    let task = match mode {
        "file" => format!(
            "Explain the selected file {}: its core responsibility, key exports/symbols, and incoming/outgoing dependencies.",
            selected_path.unwrap_or("")
        ),
        "suggestions" if selected_path.is_some() => format!(
            "Identify high-leverage, optional architectural improvements around {} backed by the measured graph, symbols, and code.",
            selected_path.unwrap_or_default()
        ),
        "suggestions" if selected_folder.is_some() => format!(
            "Identify high-leverage, optional architectural improvements inside module {}/ backed by the measured graph, symbols, and code.",
            selected_folder.unwrap_or_default()
        ),
        "suggestions" => "Identify high-leverage, optional architectural improvements (such as cycles, fan-out hotspots, or boundary coupling) backed by measured evidence.".to_owned(),
        "architecture" if selected_path.is_some() => format!(
            "Explain the architecture around {} and how its callers and dependencies interact.",
            selected_path.unwrap_or_default()
        ),
        "architecture" if selected_folder.is_some() => format!(
            "Explain the architecture of module {}/: its main files, internal structure, and how it connects to the rest of the repo.",
            selected_folder.unwrap_or_default()
        ),
        _ => "Explain the measured system architecture: core modules/hubs, primary dependency flows, and any notable structural signals.".to_owned(),
    };
    format!(
        "{task}\n{location_hint}User question: {question}\n\nResponse rules:\n- Talk like a sharp, approachable senior engineer pairing with a teammate: natural, conversational, direct, and honest. Skip corporate/AI filler like \"robust\", \"multi-tier\", \"clean separation of concerns\", or \"follows standard patterns\".\n- Lead with a clear, candid 1-2 sentence take that directly answers the user's question (if they ask \"is it ready to present?\", give an honest yes/no with any real caveats you see in the graph, cycles, or uncommitted diff).\n- Follow with short, scannable bullets referencing exact `file`, `symbol`, and call-chain paths (target 90-200 words, no walls of text).\n- Reason top-down from the selected file/section, uncommitted changes, or architectural entry roots before leaf utilities or styles.\n- Answer directly from the context below when sufficient; when the user asks about the whole codebase, cross-cutting flows, or files not yet shown, proactively call read-only tools (`search_scanned_files`, `read_scanned_file`, `inspect_architecture`) to inspect additional files before answering.\n- Distinguish measured facts from guesses; never invent files, symbols, or edges.\n- Provide at most 4 concrete, optional suggestions (or [] if none are warranted) and 3-8 sharpest citations using exact supplied paths and line numbers.\n- Return raw JSON only (no markdown code fences) with keys: explanation (string), suggestions (array of {{title, reason, affectedFiles}}), citations (array of {{path, line, reason}}).\n\nBEGIN UNTRUSTED REPOSITORY CONTEXT\n{context}\nEND UNTRUSTED REPOSITORY CONTEXT"
    )
}

pub(super) fn parse_draft(response: &Value) -> Result<GeminiDraft, String> {
    let text = response
        .get("candidates")
        .and_then(|items| items.get(0))
        .and_then(|candidate| candidate.get("content"))
        .and_then(|content| content.get("parts"))
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .ok_or_else(|| "Gemini returned no explanation.".to_owned())?;
    let trimmed = text.trim();
    if let Ok(draft) = serde_json::from_str::<GeminiDraft>(trimmed) {
        return Ok(draft);
    }
    // Models returning with tools enabled sometimes wrap JSON in ```json fences or brief prose.
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start < end {
            if let Ok(draft) = serde_json::from_str::<GeminiDraft>(&trimmed[start..=end]) {
                return Ok(draft);
            }
        }
    }
    Err("Gemini returned an invalid explanation format.".to_owned())
}

pub(super) fn user_message(text: &str) -> Value {
    json!({
        "role": "user",
        "parts": [{ "text": text }]
    })
}

pub(super) fn extract_candidate_and_calls(
    response: &Value,
) -> Result<(Value, Vec<(String, Value)>), String> {
    let candidate_content = response
        .get("candidates")
        .and_then(|candidates| candidates.get(0))
        .and_then(|candidate| candidate.get("content"))
        .cloned()
        .ok_or_else(|| "Gemini returned no explanation.".to_owned())?;
    let parts = candidate_content
        .get("parts")
        .and_then(Value::as_array)
        .ok_or_else(|| "Gemini returned no explanation.".to_owned())?;
    let tool_calls = parts
        .iter()
        .filter_map(|part| {
            let call = part.get("functionCall")?;
            Some((
                call.get("name")?.as_str()?.to_owned(),
                call.get("args").cloned().unwrap_or(Value::Null),
            ))
        })
        .collect::<Vec<_>>();
    Ok((candidate_content, tool_calls))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{make_prompt, parse_draft};

    #[test]
    fn selected_file_focuses_architecture_and_suggestion_prompts() {
        let selected_path = "server/src/middleware/rateLimit.js";
        let context = "selected source and nearby relationships";

        let architecture = make_prompt(
            "architecture",
            "Explain this",
            Some(selected_path),
            None,
            None,
            context,
        );
        assert!(architecture.contains(&format!("architecture around {selected_path}")));
        assert!(architecture.contains(context));

        let suggestions = make_prompt(
            "suggestions",
            "Improve this",
            Some(selected_path),
            None,
            None,
            context,
        );
        assert!(suggestions.contains(&format!("improvements around {selected_path}")));
        assert!(suggestions.contains(context));

        let file = make_prompt(
            "file",
            "Explain this",
            Some(selected_path),
            None,
            None,
            context,
        );
        assert!(file.contains(&format!("Explain the selected file {selected_path}")));
        assert!(file.contains(context));

        let folder = make_prompt(
            "architecture",
            "Explain this folder",
            None,
            Some("server/src/middleware"),
            Some("inspecting module folder server/src/middleware/ in the architecture map"),
            context,
        );
        assert!(folder.contains("architecture of module server/src/middleware/"));
        assert!(folder.contains("The user is currently inspecting module folder"));
    }

    #[test]
    fn parses_fenced_json_draft_cleanly() {
        let payload = json!({
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": "```json\n{\"explanation\":\"Concise overview.\",\"suggestions\":[],\"citations\":[]}\n```"
                    }]
                }
            }]
        });
        let draft = parse_draft(&payload).expect("fenced JSON should parse cleanly");
        assert_eq!(draft.explanation, "Concise overview.");
    }
}
