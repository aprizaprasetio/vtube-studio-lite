<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" alt="VoidTube Studio Lite icon">
</p>

# VoidTube Studio Lite

Open-source Live2D model viewer that gets your model into your stream without
eating your device's resources. One window, one loopback page: the app does the
capturing and rendering work; the browser source just shows the result.

Desktop viewer for Live2D Cubism `.zip` models exported for VTube Studio. Open a zip and it unpacks on your machine, then plays in a Tauri window. Optional webcam face tracking drives the model: a desktop stand-in for Kalidokit, built on MediaPipe Face Landmarker.

Product spec: [`docs/spec.md`](docs/spec.md). Internals: [`docs/architecture.md`](docs/architecture.md).

## Download

Grab the installer for your OS from [Releases](https://github.com/aprizaprasetio/vtube-studio-lite/releases):

- **Windows**: `.exe` (NSIS installer) or `.msi`
- **macOS**: universal `.dmg` (Apple silicon and Intel)
- **Linux**: `.AppImage` (make it executable, then run it) or `.deb` (Debian/Ubuntu)

Builds aren't signed: Windows SmartScreen and macOS Gatekeeper may show a warning
until code signing is set up.

## System requirements

- **Windows** 10/11 (x64) with WebView2 (preinstalled)
- **macOS** 10.13+ (Apple silicon or Intel)
- **Linux** x64 with WebKitGTK 4.1 (Ubuntu 22.04+, Debian 12+)
- A WebGL2-capable GPU
- Optional: webcam for face tracking, microphone for mouth sync

## Build requirements

- [Bun](https://bun.sh) 1.3+
- Rust toolchain (stable)
- Windows: WebView2
- Linux: WebKitGTK 4.1 development packages
- macOS: Xcode command line tools

## Run

```sh
bun install
bun start       # = bun run tauri dev
```

`bun start` (or any Vite build) fetches the MediaPipe model and wasm into `public/vendor/`. Live2D's Cubism Core is proprietary and not downloaded: place `live2dcubismcore.min.js` there, or use the Ayagami renderer for the session page (`?engine=wasm`).

`bun run tauri build` builds the desktop installers; it runs `bun run build` first. `bun lint` runs Bun's built-in type checker, `bun fmt --check` checks formatting; `bun test` runs the frontend, `cd src-tauri && cargo test` the shell, and `cargo test -p vtube-engine` the wasm renderer.

## Use

- Drag a VTube Studio model `.zip` onto the window (or use **Choose a ZIP File**). The app unpacks it into the app data directory:
  - Windows `%APPDATA%\com.voidtube.viewer\models`
  - macOS `~/Library/Application Support/com.voidtube.viewer/models`
  - Linux `~/.local/share/com.voidtube.viewer/models`
- Click a model to load it; `✕` deletes it.
- **Camera** and **Microphone** pick the input devices (Default uses the OS default).
- **View** picks **Full body**, **Half body** (waist up) or **Bust up** (head and shoulders, for a corner cam).
- **Scale** (slider or number) resizes the model on top of the view; drag the model to move it.
- Toggle **Face tracking** to drive head angle, blinks, mouth and brows from your webcam.
- The model looks toward the pointer wherever it is in the window (and in the session page while a session runs); face tracking takes over the head angle while it is on.
- Toggle **Mouth** to move the mouth from microphone loudness; it works with or without face tracking and takes over the mouth while enabled.
- **Camera preview** hides the webcam thumbnail without stopping tracking.
- **Settings** at the bottom of the panel holds **Theme** (System / Light / Dark) and **GPU** (Auto / Integrated graphics / Dedicated GPU). Changing the GPU saves the choice and restarts the app so the webview picks the adapter.

## Web session

1. Load a model and pick the view you want.
2. Press **Start web session**. The app hides the model view (the panel says so); the URL below the button is the one to use.
3. In your streaming app (OBS, Streamlabs and similar) add a **Browser** source and paste that URL. Set the source size to the frame you want (e.g. 640×640 for Bust up). The page background is transparent, so the model composites over your scene.
4. The app keeps the camera and microphone and pushes face and mouth parameters to the session page, so the streamed model matches what the app tracks. The streaming app never opens the devices itself.
5. Press **Stop session** to bring the model view back. To change the model or view, stop the session, make the change, then refresh the browser source with the new URL.
- The app doesn't read models from the repo's `models/` folder; copy those folders into the app data directory if you want them in the library.
- Models imported under the old app name lived under `com.kaliodit.viewer`; move that folder's `models/` contents into `com.voidtube.viewer/models` once.

## How it works

- `src-tauri/src/models.rs`: unzips, rejects zip-slip paths, finds the `.model3.json`, re-roots files at the model folder, stores metadata. Unit tests cover it.
- `src-tauri/src/lib.rs`: Tauri commands for models, GPU and the session (`list_models`, `upload_model`, `delete_model`, `get_gpu_mode`, `set_gpu_mode`, `restart_app`, `start_session`, `stop_session`, `push_session_params`), the `voidtube://` protocol that serves unpacked model files to the webview, and the code that creates the main window with the saved GPU preference.
- `src/main.ts`: PIXI + `pixi-live2d-display` rendering, model list, import, devices, tracking wiring, and the settings dock.
- `src/viewer.ts`: the page a browser source loads. It renders the same model and preset, polling parameters from the session server.
- `src/presets.ts`: Full body / Half body / Bust up / Custom framing math.
- `src/gpu.ts`: normalizes GPU modes and maps them to the WebGL `powerPreference`.
- `src/backend.ts`: typed wrappers around the Tauri commands.
- `src/tracking.ts`: MediaPipe `FaceLandmarker` on the webcam.
- `src/mouth.ts`: microphone loudness → `ParamMouthOpenY` (Web Audio, fully local).
- `src-tauri/src/session.rs`: local HTTP server for the web session (viewer page, `/api/models`, `/files`, `/params`).
- `src/params.ts`: landmarks/blendshapes → Cubism parameters.
- `vite.config.ts`: builds the app and fetches MediaPipe's wasm/model into `public/vendor/`. You place Cubism Core by hand; the Ayagami renderer (`src-tauri/wasm/`) does not need it.

## Limits

- Cubism 3+ only (`.model3.json`). The app rejects Cubism 2 models with a message.
- No motion/expression UI.
- Tracking needs the camera free: VTube Studio holding the webcam makes the app fail to open it. Close it, or use a virtual camera.
- Mouth sync needs the microphone free; while it is enabled the face tracker's jaw signal is ignored.
- The web session uses the fixed local port `127.0.0.1:7373`; only one session can run at a time.
- GPU switching restarts the app. On Windows (WebView2) it forces the integrated or high-performance adapter; other platforms only pass a WebGL `powerPreference` hint. You can't pick a GPU by name.
- In `bun start`, Vite serves the session page; the packaged build serves it from the app itself.
- Webcam support depends on the platform webview: WebView2 and WKWebView work; some WebKitGTK builds expose no camera device to web content.

## License

MIT License. © 2026 [aprizaprasetio](https://github.com/aprizaprasetio).
See [LICENSE.md](LICENSE.md).

The Live2D Cubism Core runtime and the MediaPipe model are not covered by this
license; they keep their own terms.
