use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use crate::models;

pub const PORT: u16 = 7373;

pub struct Snapshot {
    pub preset: String,
    pub params: serde_json::Value,
    pub zoom: f64,
    pub offset: [f64; 2],
    pub tracking: bool,
}

pub struct Active {
    pub server: Arc<tiny_http::Server>,
    pub snapshot: Arc<Mutex<Snapshot>>,
}

#[derive(Default)]
pub struct State(pub Mutex<Option<Active>>);

pub fn bind() -> Result<tiny_http::Server, String> {
    let mut last_error = String::new();
    // stopping a session drops the listener asynchronously; a quick restart can hit the old socket
    for _ in 0..20 {
        match tiny_http::Server::http(("127.0.0.1", PORT)) {
            Ok(server) => return Ok(server),
            Err(err) => last_error = err.to_string(),
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(format!(
        "Could not start the web session server on 127.0.0.1:{PORT}: {last_error}"
    ))
}

pub fn viewer_url(app: &tauri::AppHandle, model_id: &str, preset: &str) -> String {
    // in dev Vite serves the viewer and proxies /api, /files and /params here
    #[cfg(dev)]
    let origin = app
        .config()
        .build
        .dev_url
        .as_ref()
        .map(|url| url.as_str().trim_end_matches('/').to_string())
        .unwrap_or_else(|| format!("http://127.0.0.1:{PORT}"));
    #[cfg(not(dev))]
    let origin = {
        let _ = app;
        format!("http://127.0.0.1:{PORT}")
    };

    format!("{origin}/viewer.html?id={model_id}&preset={preset}")
}

pub fn serve(
    app: tauri::AppHandle,
    models_root: PathBuf,
    server: Arc<tiny_http::Server>,
    snapshot: Arc<Mutex<Snapshot>>,
) {
    for request in server.incoming_requests() {
        let url = request.url().to_string();
        let path = url.split('?').next().unwrap_or("/");

        let response = if path == "/params" {
            let snap = match snapshot.lock() {
                Ok(snap) => snap,
                Err(_) => continue,
            };
            let body = serde_json::json!({
                "preset": snap.preset,
                "params": snap.params,
                "zoom": snap.zoom,
                "offset": snap.offset,
                "tracking": snap.tracking
            });
            respond(200, "application/json", body.to_string().into_bytes())
        } else if path == "/api/models" {
            match models::list_models(&models_root)
                .and_then(|list| serde_json::to_string(&list).map_err(|err| err.to_string()))
            {
                Ok(body) => respond(200, "application/json", body.into_bytes()),
                Err(err) => respond(500, "text/plain", err.into_bytes()),
            }
        } else if let Some(encoded) = path.strip_prefix("/files/") {
            match models::model_file(&models_root, encoded)
                .and_then(|file| std::fs::read(&file).ok().map(|data| (file, data)))
            {
                Some((file, data)) => respond(
                    200,
                    mime_guess::from_path(&file)
                        .first_or_octet_stream()
                        .essence_str(),
                    data,
                ),
                None => not_found(),
            }
        } else {
            match asset(&app, path) {
                Some((mime, data)) => respond(200, &mime, data),
                None => not_found(),
            }
        };

        let _ = request.respond(response);
    }
}

// Serves the built viewer page and its assets, so a browser source can load them.
fn asset(app: &tauri::AppHandle, url_path: &str) -> Option<(String, Vec<u8>)> {
    let path = url_path.trim_start_matches('/');
    if path.is_empty()
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    app.asset_resolver()
        .get(path.to_string())
        .map(|asset| (asset.mime_type, asset.bytes))
}

fn respond(
    status: u16,
    content_type: &str,
    body: Vec<u8>,
) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    tiny_http::Response::from_data(body)
        .with_status_code(status)
        .with_header(
            tiny_http::Header::from_bytes(&b"Content-Type"[..], content_type.as_bytes()).unwrap(),
        )
        .with_header(
            tiny_http::Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap(),
        )
}

fn not_found() -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    respond(404, "text/plain", b"Not found".to_vec())
}
