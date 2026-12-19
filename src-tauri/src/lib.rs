use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::http;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

mod models;
mod session;

use models::ModelMeta;
use session::{Active, Snapshot, State as SessionState};

fn models_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("models"))
        .map_err(|err| err.to_string())
}

const BROWSER_BASE_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// Only the three adapters the webview can actually steer between: OS default, low power, high performance.
fn normalize_gpu_mode(mode: &str) -> &'static str {
    match mode.trim() {
        "integrated" => "integrated",
        "dedicated" => "dedicated",
        _ => "auto",
    }
}

#[cfg(any(target_os = "windows", test))]
fn gpu_browser_args(mode: &str) -> String {
    match normalize_gpu_mode(mode) {
        "integrated" => format!("{BROWSER_BASE_ARGS} --force_low_power_gpu"),
        "dedicated" => format!("{BROWSER_BASE_ARGS} --force-high-performance-gpu"),
        _ => BROWSER_BASE_ARGS.to_string(),
    }
}

fn gpu_config_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("gpu.txt"))
        .map_err(|err| err.to_string())
}

fn read_gpu_mode(app: &tauri::AppHandle) -> Result<String, String> {
    let path = gpu_config_file(app)?;
    let raw = fs::read_to_string(path).unwrap_or_default();
    Ok(normalize_gpu_mode(&raw).to_string())
}

fn write_gpu_mode(app: &tauri::AppHandle, mode: &str) -> Result<String, String> {
    let path = gpu_config_file(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    let mode = normalize_gpu_mode(mode);
    fs::write(path, mode).map_err(|err| err.to_string())?;
    Ok(mode.to_string())
}

fn create_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("VoidTube Studio Lite")
        .inner_size(1100.0, 700.0)
        .min_inner_size(640.0, 480.0);
    #[cfg(target_os = "windows")]
    let builder = {
        let mode = read_gpu_mode(app).unwrap_or_else(|_| "auto".to_string());
        builder.additional_browser_args(&gpu_browser_args(&mode))
    };
    builder.build()?;
    Ok(())
}

/// Keeps only the views the viewer understands; older builds saved and pushed `facecam`.
fn normalize_preset(preset: &str) -> &'static str {
    match preset {
        "half" => "half",
        "bust" | "facecam" => "bust",
        "custom" => "custom",
        _ => "full",
    }
}

#[tauri::command]
fn list_models(app: tauri::AppHandle) -> Result<Vec<ModelMeta>, String> {
    models::list_models(&models_dir(&app)?)
}

#[tauri::command]
fn upload_model(app: tauri::AppHandle, path: String) -> Result<ModelMeta, String> {
    models::save_model(&models_dir(&app)?, std::path::Path::new(&path))
}

#[tauri::command]
fn delete_model(app: tauri::AppHandle, id: String) -> Result<(), String> {
    models::delete_model(&models_dir(&app)?, &id)
}

#[tauri::command]
fn get_gpu_mode(app: tauri::AppHandle) -> String {
    read_gpu_mode(&app).unwrap_or_else(|_| "auto".to_string())
}

#[tauri::command]
fn set_gpu_mode(app: tauri::AppHandle, mode: String) -> Result<String, String> {
    write_gpu_mode(&app, &mode)
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
    app.restart();
}

fn text_response(status: http::StatusCode, body: &str) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, "text/plain")
        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body.as_bytes().to_vec())
        .unwrap()
}

// Serves unpacked model files to the webview under voidtube://localhost/files/<id>/<path>.
fn serve_model_file(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    let Some(rest) = request.uri().path().strip_prefix("/files/") else {
        return text_response(http::StatusCode::NOT_FOUND, "Not found");
    };
    let file = models_dir(ctx.app_handle())
        .ok()
        .and_then(|root| models::model_file(&root, rest));
    let Some(file) = file else {
        return text_response(http::StatusCode::NOT_FOUND, "Not found");
    };

    match fs::read(&file) {
        Ok(data) => http::Response::builder()
            .header(
                http::header::CONTENT_TYPE,
                mime_guess::from_path(&file)
                    .first_or_octet_stream()
                    .essence_str(),
            )
            .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(http::header::CACHE_CONTROL, "no-cache")
            .body(data)
            .unwrap(),
        Err(_) => text_response(http::StatusCode::NOT_FOUND, "Not found"),
    }
}

#[tauri::command]
fn start_session(
    app: tauri::AppHandle,
    state: tauri::State<'_, SessionState>,
    model_id: String,
    preset: String,
) -> Result<String, String> {
    let mut active = state.0.lock().map_err(|_| "Session state poisoned")?;
    if active.is_some() {
        return Err("A session is already running".into());
    }
    if !models::is_valid_id(&model_id) {
        return Err("Unknown model".into());
    }
    let root = models_dir(&app)?;
    if !root.join(&model_id).is_dir() {
        return Err("Load a model before starting a session".into());
    }

    let preset = normalize_preset(&preset).to_string();
    let server = Arc::new(session::bind()?);
    let snapshot = Arc::new(Mutex::new(Snapshot {
        preset: preset.clone(),
        params: serde_json::json!({}),
        zoom: 1.0,
        offset: [0.0, 0.0],
        tracking: false,
    }));

    let thread_app = app.clone();
    let thread_root = root.clone();
    let thread_server = server.clone();
    let thread_snapshot = snapshot.clone();
    std::thread::spawn(move || {
        session::serve(thread_app, thread_root, thread_server, thread_snapshot)
    });

    let url = session::viewer_url(&app, &model_id, &preset);
    *active = Some(Active { server, snapshot });
    Ok(url)
}

#[tauri::command]
fn stop_session(state: tauri::State<'_, SessionState>) {
    let Ok(mut active) = state.0.lock() else {
        return;
    };
    if let Some(session) = active.take() {
        session.server.unblock();
    }
}

#[tauri::command]
fn push_session_params(
    state: tauri::State<'_, SessionState>,
    preset: String,
    params: serde_json::Value,
    zoom: f64,
    offset_x: f64,
    offset_y: f64,
    tracking: bool,
) -> Result<(), String> {
    let active = state.0.lock().map_err(|_| "Session state poisoned")?;
    let Some(session) = active.as_ref() else {
        return Ok(());
    };
    let mut snapshot = session
        .snapshot
        .lock()
        .map_err(|_| "Session state poisoned")?;
    snapshot.preset = normalize_preset(&preset).to_string();
    snapshot.params = params;
    snapshot.zoom = zoom;
    snapshot.offset = [offset_x, offset_y];
    snapshot.tracking = tracking;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SessionState::default())
        // the webcam/microphone checkboxes are the user's consent; browsers would prompt here
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Camera => tauri::webview::PermissionResponse::Allow,
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .setup(|app| {
            create_main_window(app.handle())?;
            Ok(())
        })
        .register_uri_scheme_protocol("voidtube", |ctx, request| serve_model_file(ctx, request))
        .invoke_handler(tauri::generate_handler![
            list_models,
            upload_model,
            delete_model,
            get_gpu_mode,
            set_gpu_mode,
            restart_app,
            start_session,
            stop_session,
            push_session_params
        ])
        .run(tauri::generate_context!())
        .expect("error while running VoidTube Studio Lite");
}

#[cfg(test)]
mod tests {
    use super::{gpu_browser_args, normalize_gpu_mode, normalize_preset, BROWSER_BASE_ARGS};

    #[test]
    fn preset_names_fall_back_to_a_known_view() {
        assert_eq!(normalize_preset("full"), "full");
        assert_eq!(normalize_preset("half"), "half");
        assert_eq!(normalize_preset("bust"), "bust");
        assert_eq!(normalize_preset("custom"), "custom");
        // older builds saved and pushed `facecam`
        assert_eq!(normalize_preset("facecam"), "bust");
        assert_eq!(normalize_preset("nonsense"), "full");
    }

    #[test]
    fn gpu_modes_are_normalized() {
        assert_eq!(normalize_gpu_mode("auto"), "auto");
        assert_eq!(normalize_gpu_mode("integrated"), "integrated");
        assert_eq!(normalize_gpu_mode("dedicated"), "dedicated");
        assert_eq!(normalize_gpu_mode(" integrated "), "integrated");
        assert_eq!(normalize_gpu_mode("RTX 4090"), "auto");
        assert_eq!(normalize_gpu_mode(""), "auto");
    }

    #[test]
    fn gpu_browser_args_force_the_chosen_adapter() {
        assert_eq!(gpu_browser_args("auto"), BROWSER_BASE_ARGS);
        assert_eq!(
            gpu_browser_args("integrated"),
            format!("{BROWSER_BASE_ARGS} --force_low_power_gpu")
        );
        assert_eq!(
            gpu_browser_args("dedicated"),
            format!("{BROWSER_BASE_ARGS} --force-high-performance-gpu")
        );
    }
}
