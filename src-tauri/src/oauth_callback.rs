//! Ephemeral localhost HTTP server for Google OAuth PKCE callbacks.
//!
//! Binding `127.0.0.1:0` avoids leaving the browser stuck on Google's consent
//! screen (as happens with raw custom-scheme redirects). After receiving the
//! callback, the server emits `oauth://callback` to the webview, serves a
//! confirmation page that returns focus via `astryx://focus`, and shuts down.

use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

use tauri::{AppHandle, Emitter, Manager};

const CALLBACK_PATH: &str = "/auth/callback";
const PREFERRED_PORT: u16 = 43_821;
const SERVER_TIMEOUT: Duration = Duration::from_secs(180);
static LISTENER_GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn start_oauth_callback_server(app: AppHandle) -> Result<String, String> {
    let listener = TcpListener::bind(("127.0.0.1", PREFERRED_PORT))
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))
        .map_err(|error| format!("Could not start local sign-in listener: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Could not read local sign-in port: {error}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Could not configure local sign-in listener: {error}"))?;

    let generation = LISTENER_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let redirect_url = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");

    std::thread::spawn(move || {
        serve_single_callback(listener, port, generation, app);
    });

    Ok(redirect_url)
}

fn serve_single_callback(listener: TcpListener, port: u16, generation: u64, app: AppHandle) {
    let deadline = Instant::now() + SERVER_TIMEOUT;
    while Instant::now() < deadline {
        if LISTENER_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if handle_connection(stream, port, &app) {
                    return;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => return,
        }
    }
}

fn handle_connection(mut stream: TcpStream, port: u16, app: &AppHandle) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let mut buffer = [0u8; 8192];
    let bytes_read = match stream.read(&mut buffer) {
        Ok(n) if n > 0 => n,
        _ => return false,
    };

    let request = String::from_utf8_lossy(&buffer[..bytes_read]);
    let request_line = request.lines().next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if method != "GET" {
        let _ = stream.write_all(
            b"HTTP/1.1 405 Method Not Allowed\r\nAllow: GET\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return false;
    }

    // Ignore secondary browser requests like /favicon.ico and keep waiting for the callback.
    let path_only = target.split('?').next().unwrap_or("");
    if path_only != CALLBACK_PATH {
        let _ = stream.write_all(
            b"HTTP/1.1 204 No Content\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return false;
    }

    let is_error = target.contains("error=");
    let body = callback_html(is_error);
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();

    let full_url = format!("http://127.0.0.1:{port}{target}");
    let _ = app.emit("oauth://callback", full_url);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        let _ = window.set_always_on_top(false);
    }

    true
}

fn callback_html(is_error: bool) -> &'static str {
    if is_error {
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>ASTRYX Sign-in</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d11;color:#eceef2;font:14px/1.5 -apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif}
  main{max-width:360px;padding:24px 28px;border:1px solid #202531;border-radius:10px;background:#11141b;text-align:center}
  h1{margin:0 0 8px;font-size:16px;font-weight:600}
  p{margin:0;color:#8b93a5;font-size:13px}
</style>
</head>
<body>
<main>
  <h1>Sign-in was not completed</h1>
  <p>You can close this tab and return to ASTRYX.</p>
</main>
</body>
</html>"#
    } else {
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Signed in to ASTRYX</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d11;color:#eceef2;font:14px/1.5 -apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif}
  main{max-width:360px;padding:24px 28px;border:1px solid #202531;border-radius:10px;background:#11141b;text-align:center}
  h1{margin:0 0 8px;font-size:16px;font-weight:600}
  p{margin:0;color:#8b93a5;font-size:13px}
  a{display:inline-block;margin-top:16px;padding:7px 14px;border-radius:6px;background:#eceef2;color:#0b0d11;font-size:12px;font-weight:500;text-decoration:none}
</style>
</head>
<body>
<main>
  <h1>Signed in to ASTRYX</h1>
  <p>You can close this tab and return to the app.</p>
  <a href="astryx://focus">Open ASTRYX</a>
</main>
<script>setTimeout(function(){try{window.close();}catch(_){}},200);</script>
</body>
</html>"#
    }
}
