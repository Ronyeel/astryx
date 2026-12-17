#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("mcp") {
        if let Err(err) = astryx_desktop_lib::mcp::run_mcp_cli(&args[1..]) {
            eprintln!("ASTRYX MCP error: {err}");
            std::process::exit(1);
        }
        return;
    }

    astryx_desktop_lib::run();
}
