# Architecture

How VoidTube Studio Lite is put together. For the product-level view see
[spec.md](./spec.md); to build and run it see the [README](../README.md).

## Stack

| Layer | Technology |
| --- | --- |
| Shell | Tauri 2 (Rust), one app window |
| UI / render | TypeScript + Vite, PIXI 6 and `pixi-live2d-display` (Cubism 4) |
| Renderer (experimental) | `src-tauri/wasm/`: Ayagami 0.2 compiled to WebGL2 wasm, opt in with `?engine=wasm` |
| Tracking | `@mediapipe/tasks-vision` `FaceLandmarker` (webcam) |
| Mouth | Web Audio `AnalyserNode` RMS (microphone) |
| Session output | `tiny_http` loopback server in Rust; the viewer page runs in the browser source |

Two web pages share the code: the app window (`index.html`) and the session
viewer (`viewer.html`).

## Data flow

```mermaid
flowchart LR
    Cam[Webcam] --> Track[tracking.ts MediaPipe]
    Mic[Microphone] --> Mouth[mouth.ts Web Audio RMS]
    Track --> Params[params.ts mapping]
    Mouth --> Params
    Params --> App[main.ts render and look-at]
    App -->|push every 33 ms| Server[session.rs 127.0.0.1:7373]
    Zip[.zip] --> Import[models.rs unzip and validate]
    Import --> Disk[(app data models id)]
    Disk -->|voidtube files| App
    Disk -->|/files| Server
    Server -->|/params /api/models| Viewer[viewer.ts in the browser source]
    Viewer --> Browser[Streaming app browser source]
```

The app is the only writer of parameters; the session page is a read-only
display.

## Experimental Rust renderer

`src-tauri/wasm/` renders the session page when the URL has `engine=wasm`. It is
a `wasm32` workspace member; `default-members` keeps `cargo build` and
`tauri build` on the desktop app.

- `src/engine.ts` fetches the model files, calls `Engine.load`, and applies
  `placement()` framing.
- `Engine` draws with wgpu's WebGL2 backend and clears to transparent.
  `src-tauri/wasm/src/lib.rs` tests the screen to clip conversion.
- Parameters come from `/params`, same as the PIXI viewer.
- Build with `bun run wasm` (needs the wasm target and `wasm-bindgen-cli`
  0.2.130). `public/wasm/` is gitignored.
- Ayagami 0.2 has no motions, expressions, pose or physics yet, and the app
  window still uses PIXI, so `live2dcubismcore.min.js` must stay in
  `public/vendor/`.

## Model import pipeline

`src-tauri/src/models.rs`:

1. Reject empty files and files over `MAX_UPLOAD_BYTES` (300 MB).
2. Read each zip entry, normalizing `\` to `/`, dropping `__MACOSX/` and
   `.DS_Store`, and rejecting absolute paths, drive letters, `..` segments and
   NUL bytes (zip-slip guard).
3. Find the shallowest `.model3.json` (ties broken by name length). If none,
   report a `.model.json` as unsupported Cubism 2, else "no model found".
4. Re-root every file at the model's folder so relative references (textures,
   `.moc3`, motions) stay valid.
5. Write into a temporary directory, then rename it to
   `<slug>-<unix-millis>` for an atomic save, with a `.meta.json` that records
   `{ id, name, model, createdAt }`.

Storage layout:

```
<app data dir>/models/
  <slug>-<millis>/
    .meta.json          # metadata; the app fills in `url` when listing
    <model files>       # re-rooted at the model folder
```

App data directory: `%APPDATA%\com.voidtube.viewer` (Windows),
`~/Library/Application Support/com.voidtube.viewer` (macOS),
`~/.local/share/com.voidtube.viewer` (Linux).

## Parameter pipeline

- `src/params.ts` maps MediaPipe output to standard Cubism 4 parameters.
  Landmarks give head pose (`measurePose`), blendshapes give eyes, brows and
  mouth (`poseToParams`). Signs assume a mirrored selfie view.
- `src/main.ts` keeps one `current` record, and each source writes its own
  values into it:
  - face tracking writes the tracked parameters (smoothed), after a 20-frame
    neutral baseline so "looking forward" means neutral;
  - the pointer fills `ParamEyeBallX/Y` and, when tracking is off, the head and
    body angle (`ParamAngleX/Y/Z`, `ParamBodyAngleX`);
  - the microphone owns `ParamMouthOpenY` while it runs.
- The app applies parameters to the in-app model in `afterMotionUpdate` (after
  motions, before the draw) and writes them to the session every 33 ms. While
  the webcam drives the eyes, the app pauses the model's built-in blink (and
  resumes it when tracking stops); otherwise it would overwrite
  `ParamEyeLOpen/ROpen` after the app applies the tracked values. Stopping
  tracking also returns the mouth and brows to rest so the model does not hold
  the last expression.
- `src/viewer.ts` polls `/params` every 33 ms and applies the same values in its
  own `afterMotionUpdate`, so both renderers stay in sync without the browser
  source reading the devices. It pauses its own eye blink whenever the payload
  carries tracked eye values. The page also follows the cursor in its own
  window: once it has seen a pointer it overrides `ParamEyeBallX/Y` (and the head
  and body angles when the payload says face tracking is off), so the pointer
  works in the browser source; before that it shows the app's pushed look-at.

`src/presets.ts` holds the framing math: `scale = min(screen / model) * zoom`,
centered horizontally, vertically offset by `anchorY`, then multiplied by the
custom scale (only for the `custom` preset) and shifted by the drag offsets
(screen fractions).

## Session server

`src-tauri/src/session.rs`, one thread per session, bound to `127.0.0.1:7373`.
It binds loopback only and retries for ~1 s because stopping a session releases
the socket asynchronously.

| Route | Purpose |
| --- | --- |
| `GET /params` | Latest `{ preset, params, zoom, offset, tracking }` snapshot. |
| `GET /api/models` | Model list for the viewer. |
| `GET /files/<id>/<path>` | One file inside an unpacked model. |
| `GET /<asset>` | The built viewer page and its assets, from Tauri's asset resolver. |

Notes:

- There are no write routes. The app pushes a snapshot through the Tauri command
  `push_session_params` into a `Mutex<Snapshot>`; the server only reads it.
- In dev, Vite (`devUrl`) serves the viewer page and proxies `/api`, `/files`
  and `/params` to `127.0.0.1:7373`. In packaged builds the session server
  serves the page and assets itself.
- `start_session` validates the model id, refuses a second session, and returns
  the viewer URL. `stop_session` unblocks and drops the server.

## App window and protocol

The shell builds for desktop only. The lib is an `rlib` with no mobile entry
point, and `capabilities/default.json` lists Linux, macOS and Windows.

`src-tauri/src/lib.rs` registers the `voidtube` URI scheme, reachable at
`http://voidtube.localhost` on Windows and `voidtube://localhost` elsewhere.
`/files/<id>/<path>` resolves through `models::model_file`, which validates the
id (alphanumeric and `-`) and every path segment (no empty, `.`, `..`, `\` or
NUL) and only serves existing files under the models directory.

`create_main_window` builds the main window in the `setup` hook instead of
`tauri.conf.json`, so on Windows it can pass WebView2
`additional_browser_args` from the saved GPU mode (`<app data dir>/gpu.txt`):
`--force_low_power_gpu` for Integrated graphics, `--force-high-performance-gpu`
for Dedicated GPU, and neither for Auto. The app also passes a WebGL
`powerPreference` to PIXI on every platform. Changing the mode in the UI calls
`set_gpu_mode` and `restart_app` (`AppHandle::restart`) so the new webview
arguments take effect.

`src/backend.ts` holds the typed `invoke` wrappers around the commands:
`list_models`, `upload_model`, `delete_model`, `get_gpu_mode`, `set_gpu_mode`,
`restart_app`, `start_session`, `stop_session`, `push_session_params`.

The **Settings** toggle at the bottom of the panel expands the Theme picker
(stored in `localStorage`) and the GPU picker (persisted by the shell in
`gpu.txt`).

The webview auto-allows camera and microphone permission requests; the two
checkboxes are the user's explicit consent.

## Trust boundaries

| Boundary | Guard |
| --- | --- |
| Untrusted `.zip` | Zip-slip/absolute/drive/NUL rejection, size cap, temp-dir then rename. |
| Model file requests | `is_valid_id`, per-segment path checks, file must exist under the models dir. |
| Asset requests (session) | Rejects empty/`.`/`..` segments, then only serves resolved bundle assets. |
| Network exposure | Session server binds `127.0.0.1`; nothing is uploaded. |

## Tests

- `bun test`: `test/params.test.ts`, `test/mouth.test.ts`,
  `test/presets.test.ts`, `test/gpu.test.ts`.
- `cd src-tauri && cargo test`: import, path-safety, list/save/delete in
  `models.rs`; preset and GPU setting helpers in `lib.rs`.
- `cd src-tauri && cargo test -p vtube-engine`: wasm renderer framing tests.

## Adding a feature

- **A new view preset:** add to `PRESETS` in `src/presets.ts` and the `<select>`
  in `index.html`. Both the app and the viewer read the same preset name.
- **A new tracked parameter:** add it to `PARAM_KEYS`/`ALL_PARAMS` in
  `src/params.ts`, map it in `poseToParams`, and it flows to the session page
  automatically through the parameter push.
- **A new Tauri command:** add it in `src-tauri/src/lib.rs`, register it in
  `generate_handler!`, and wrap it in `src/backend.ts`.
