# VoidTube Studio Lite

Open source Live2D model viewer that gets your model into your stream without
eating your device's resources. One window, one loopback page: the app does the
capturing and rendering work, the browser source just shows the result.

Desktop viewer for Live2D Cubism `.zip` models exported for VTube Studio. Open a zip, it unpacks on your machine and plays in a Tauri window. Optional webcam face tracking drives the model (a desktop stand-in for Kalidokit, using MediaPipe Face Landmarker).

Product spec: [`docs/spec.md`](docs/spec.md). Internals: [`docs/architecture.md`](docs/architecture.md).

## Download

Grab the installer for your OS from [Releases](https://github.com/aprizaprasetio/vtube-studio-lite/releases):

- **Windows** — `.exe` (NSIS installer) or `.msi`
- **macOS** — universal `.dmg` (Apple silicon and Intel)
- **Linux** — `.AppImage` (make it executable, then run it) or `.deb` (Debian/Ubuntu)

Builds are unsigned: Windows SmartScreen and macOS Gatekeeper may show a warning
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

`bun start` (or any Vite build) fetches what the app cannot ship: Live2D's proprietary Cubism Core and the MediaPipe face model, into `public/vendor/`. Drop the files there yourself to build offline.

`bun run tauri build` builds the desktop installers (the frontend is built by `bun run build` first). `bun lint` runs Bun's built-in type checker, `bun fmt --check` checks formatting; `bun test` and `cd src-tauri && cargo test` run the tests.

## Use

- Drag a VTube Studio model `.zip` onto the window (or use **Choose a .zip**). It is unpacked to the app data directory:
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
2. Press **Start web session**. The app preview hides (the panel says so) and the URL shown below the button is the one to use.
3. In your streaming app (OBS, Streamlabs and similar) add a **Browser** source and paste that URL. Set the source size to your camera frame (e.g. 640×640 for Bust up). The page background is transparent, so the model composites over your scene.
4. The app keeps the camera/microphone; face and mouth parameters are pushed to the session page, so both show the same motion. The streaming app never opens the devices itself.
5. Press **Stop session** to bring the in-app preview back. Changing the model or view requires stopping, changing it, and refreshing the browser source with the new URL.
- Models previously stored in the repo's `models/` folder are not read automatically; copy those folders into the app data directory to keep them.
- Models imported under the old app name lived under `com.kaliodit.viewer`; move that folder's `models/` contents into `com.voidtube.viewer/models` once.

## How it works

- `src-tauri/src/models.rs` — unzips, rejects zip-slip paths, finds the `.model3.json`, re-roots files at the model folder, stores metadata. Covered by unit tests.
- `src-tauri/src/lib.rs` — Tauri commands (`list_models`, `upload_model`, `delete_model`, `get_gpu_mode`, `set_gpu_mode`, `restart_app`), the `voidtube://` protocol that serves unpacked model files to the webview, and creation of the main window with the saved GPU preference.
- `src/main.ts` — PIXI + `pixi-live2d-display` rendering, model list, import, devices, tracking wiring, and the settings dock.
- `src/viewer.ts` — the page a browser source loads: same model/preset, parameters polled from the session server.
- `src/presets.ts` — Full body / Half body / Bust up / Custom framing math.
- `src/gpu.ts` — GPU mode normalizing and the WebGL `powerPreference` mapping.
- `src/backend.ts` — typed wrappers around the Tauri commands.
- `src/tracking.ts` — MediaPipe `FaceLandmarker` on the webcam.
- `src/mouth.ts` — microphone loudness → `ParamMouthOpenY` (Web Audio, fully local).
- `src-tauri/src/session.rs` — local HTTP server for the web session (viewer page, `/api/models`, `/files`, `/params`).
- `src/params.ts` — landmarks/blendshapes → Cubism parameters.
- `vite.config.ts` — builds the app, and fetches `public/vendor/` assets the repo cannot ship: `live2dcubismcore.min.js` (Live2D's proprietary runtime, subject to Live2D's terms), `face_landmarker.task` and the MediaPipe wasm files.

## Limits

- Cubism 3+ only (`.model3.json`). Cubism 2 models are rejected with a message.
- No motion/expression UI.
- Tracking needs the camera free: VTube Studio holding the webcam makes the app fail to open it. Close it, or use a virtual camera.
- Mouth sync needs the microphone free; while it is enabled the face tracker's jaw signal is ignored.
- The web session uses the fixed local port `127.0.0.1:7373`; only one session can run at a time.
- GPU switching restarts the app. On Windows (WebView2) it forces the integrated or high-performance adapter; other platforms only pass a WebGL `powerPreference` hint. A specific GPU by name cannot be selected.
- In `bun start` (dev), the session page is served by Vite; packaged builds serve it from the app itself.
- Webcam support depends on the platform webview: WebView2 and WKWebView work; some WebKitGTK builds expose no camera device to web content.

## License

MIT License. © 2026 [aprizaprasetio](https://github.com/aprizaprasetio).
See [LICENSE.md](LICENSE.md).

The Live2D Cubism Core runtime and the MediaPipe model are not covered by this
license; they keep their own terms.
