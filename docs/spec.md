# VoidTube Studio Lite: Product Spec

> Status: draft for v0.1. Describes what VoidTube Studio Lite is, who it is
> for, and how it should behave. Implementation details live in
> [architecture.md](./architecture.md); usage lives in the [README](../README.md).

## Short description

**VoidTube Studio Lite** is an open-source desktop app that plays Live2D Cubism
models from a VTube Studio `.zip` and streams them to your broadcasting app. It
does one job: put your model on stream, using as little of your device as it
can. Webcam face tracking and microphone mouth sync are optional, and both run
locally.

It is a small native executable for Windows, macOS and Linux. Import a `.zip`,
pick a view, press **Start web session**, and add the shown URL as a Browser
source in OBS or any other app that takes one.

## The problem

Streaming a Live2D model usually means one of two things:

- **A browser-based viewer.** You upload your rig to someone else's server, or
  trust a page's scripts with it. A `.zip` exported from Cubism contains your
  full model, textures and rigging; that is your IP, and it should not have to
  leave the disk to be seen.
- **A full vtuber suite.** VTube Studio and similar are powerful, but they are a
  lot of app for "show my model on stream".

VoidTube Studio Lite exists for that gap: it runs locally, and setup is short.

## Principles

1. **Local by default.** The model stays on disk; the app and the session page
   read it over loopback only. Nothing is uploaded.
2. **One capture source.** The app owns the camera and microphone; the
   broadcasting app only displays and never opens the devices itself.
3. **A native executable, not a website.** Install and run like any desktop app
   on Windows, macOS and Linux.
4. **Few knobs.** Presets for Full body, Half body and Bust up cover the usual
   shots, so a stream needs almost no configuration.

## Target users

- Vtubers and streamers who rig models in Cubism and stream through OBS or a
  similar app.
- People who want to preview or share a rig without uploading it anywhere.
- Hobbyists on modest hardware who want a viewer, not a suite.

## Feature set (v0.1)

| Feature | Behavior |
| --- | --- |
| Import | Drag a `.zip` onto the window, or **Choose a ZIP File**. The app unpacks it into the app data directory. 300 MB cap. Cubism 3+ (`.model3.json`) only. |
| Library | Model list, newest first; click to load; `✕` deletes. Persists across restarts. |
| Render | PIXI + `pixi-live2d-display` draw the model in a native window with a transparent background. |
| Scale presets | **Full body**, **Half body**, **Bust up** and **Custom**; Custom reveals a scale slider/number (20-300%). Drag-to-move position always applies; **Reset position** appears after you move the model and recenters it. |
| Pointer look-at | Head and eyes follow the pointer anywhere in the app window, and in the session page's own window while a session runs. Face tracking takes over head angle while it is on. |
| Face tracking | MediaPipe `FaceLandmarker` on the webcam: head angle, blinks, brows and mouth. Smoothed, with an averaged neutral baseline captured at start. |
| Mouth sync | Microphone loudness drives `ParamMouthOpenY`. Works with or without face tracking, and takes over the mouth while enabled. |
| Devices | The app shows the camera picker while **Face tracking** is on, and the microphone picker while **Mouth** is on; "Default" means the OS default. It remembers your choices. |
| Camera preview | Mirrored thumbnail; toggle it off without stopping tracking. |
| Theme | Small **System**, **Light** or **Dark** picker inside the **Settings** toggle at the bottom of the panel; System follows the OS. Remembered across restarts. |
| GPU | **Auto**, **Integrated graphics** or **Dedicated GPU** (e.g. RTX) picker inside Settings. Choosing another mode saves it and restarts the app; on Windows it forces the adapter via WebView2 args, elsewhere it is a WebGL `powerPreference` hint. |
| Web session | Loopback HTTP page that renders the same model and receives tracked parameters at ~30 fps. |

## View presets

Framing is `scale = min(screen / model) * zoom`, anchored at `anchorY` on the
model (see [`src/presets.ts`](../src/presets.ts)).

| Preset | `zoom` | `anchorY` | Suggested source size | Framing |
| --- | --- | --- | --- | --- |
| Full body | 1.0 | 0.50 | any | Whole model, fitted to the view. |
| Half body | 1.8 | 0.32 | any | Head to waist, sitting low in the frame. |
| Bust up | 2.6 | 0.20 | 640×640 | Head and shoulders, centered for a corner cam. |

Presets remove the zoom-and-position fiddling: pick the corner or the full-body
shot and go.

Choosing **Custom** starts from the Full body framing and adds a **Scale**
control (slider or number, 20-300%) that scales it. Dragging the model moves it
in any preset. The offsets are screen fractions: the app and the web session
apply them the same way, and both remember them across restarts.

## Web session

1. Load a model and choose a view.
2. Press **Start web session**. The app hides its own model view, says so in the
   center of that view, and shows the URL to use (`http://127.0.0.1:7373/viewer.html?id=…&preset=…`
   in packaged builds; dev builds show the Vite dev URL).
3. In your broadcasting app, add a **Browser** source with that URL and set the
   source size to your camera frame (e.g. 640×640 for Bust up). The page
   background is transparent, so the model composites over the scene.
4. The app keeps the camera and microphone and pushes face/mouth parameters to
   the page, so the streamed output matches what the app is tracking. The page
   follows the cursor in its own window; until it sees one it mirrors the app's
   pointer.
5. Press **Stop session** to bring the in-app preview back. Changing the model
   or view requires stopping the session, changing it, and refreshing the
   browser source with the new URL.

## Memory & preview hiding

Streaming should pay for one visible render, not two.

- The app captures the camera and microphone and turns them into parameters;
  the session page only displays the model. The broadcasting app does not open
  the devices.
- During a session the app hides its own model view
  (`body.session #view { visibility: hidden }`) and shows the session URL
  instead.
- **Camera preview** switches the thumbnail off; it is a preview only and
  tracking keeps running.

**Known gap (v0.1).** Hiding the view stops drawing it *visibly*, but the PIXI
render loop still runs while a session is active, so the memory/CPU saving is
partial. Closing the gap means skipping the draw (and optionally releasing the
in-app model) while the session owns the visible render; see the open
questions below.

## Privacy & trust model

- The app unpacks the `.zip` into the app data directory and serves it to the
  app via the `voidtube://` scheme (`http://voidtube.localhost` on Windows) and
  to the session page via `127.0.0.1` only. Nothing is uploaded.
- No accounts, telemetry or analytics. Runtime network use is loopback only.
  Vite fetches the MediaPipe face model at build time. Live2D's Cubism Core is
  proprietary, so you place it in `public/vendor/` by hand (or the session
  viewer uses the Ayagami renderer instead).
- The camera and microphone streams stay in memory; the app never records them.
  Mouth sync reads loudness only; face tracking reads landmarks only.
- Threat model: the risk this app removes is *a remote page or service holding
  your model*. Most browser-based viewers ask you to upload the rig, or run
  scripts you can't audit.
- One limit remains: the UI runs in the platform webview (WebView2 / WKWebView /
  WebKitGTK) and ships bundled JavaScript. The trust boundary is "code shipped
  with the app", not "no web technology". Live2D's Cubism Core is proprietary and
  subject to Live2D's terms.

## Non-goals

- Full VTube Studio parity: no motion/expression editor, no physics or
  parameter authoring, no hotkeys, no hand tracking.
- Cloud features: no accounts, sharing, sync or hosted models.
- Cubism 2 support.
- An app-specific plugin: broadcasting apps use a Browser source over loopback
  instead.
- Mobile.

## Limits

See the [README's Limits section](../README.md#limits) for detail. The ones
that matter to the product:

- Cubism 3+ only; the app rejects Cubism 2 models with an explanation.
- Tracking needs a free camera; VTube Studio holding it makes the app fail.
- The session uses the fixed loopback port `7373`; one session at a time.
- Switching GPU restarts the app. You choose integrated or dedicated, not a GPU by name.
- To change the model or view, stop the session and refresh the browser source.
- Linux webcam support depends on the WebKitGTK build.

## Open questions

- Pause the in-app renderer during a session (and optionally release the in-app
  model) so the "memory-lite" claim holds fully.
- Hide the camera preview automatically when a session starts, while keeping the
  manual toggle.
- Fall back to another port when `7373` is taken.
- Whether motion/expression playback is worth adding after v0.1.
